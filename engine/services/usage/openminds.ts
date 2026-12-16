/**
 * OpenMinds (openminds.one) — sub2api gateway wallet and /claim daily refill
 *
 * Dashboard auth and API key lookup use the sub2api JWT endpoints, while the
 * daily top-up claim and Astra balance live under /claim/api/*
 *
 *   POST /api/v1/auth/refresh
 *   GET  /api/v1/auth/me
 *   GET  /api/v1/keys
 *   GET  /claim/api/status
 *   POST /claim/api/daily
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { toFiniteNumber } from "./shared.js";
import {
  extractSub2ApiCheckinState,
  fetchSub2ApiActiveApiKey,
  fetchSub2ApiProfile,
  fetchSub2ApiProfileOnce,
  getLocalDateKey,
  makeUsdBalanceQuota,
  pickProfileString,
  readSub2ApiSessionFromPsd,
  runSub2ApiWithSessionRecovery,
  type Sub2ApiAccountProfile,
  type Sub2ApiApiKeyItem,
  type Sub2ApiCheckinRaw,
  type Sub2ApiFallbackScanner,
  type Sub2ApiFallbackSession,
  type Sub2ApiQuota,
  type Sub2ApiSessionInput,
  type Sub2ApiSiteConfig,
  type Sub2ApiUpdatedCredentials,
  type Sub2ApiUsageOptions,
} from "./sub2api.js";

const OPENMINDS_SITE: Sub2ApiSiteConfig = {
  siteKey: "openminds",
  label: "OpenMinds",
  origin: "https://openminds.one",
  referer: "https://openminds.one/home",
  keysReferer: "https://openminds.one/keys",
  meUrl: "https://openminds.one/api/v1/auth/me",
  refreshUrl: "https://openminds.one/api/v1/auth/refresh",
  apiKeysUrl:
    "https://openminds.one/api/v1/keys?page=1&page_size=20&sort_by=created_at&sort_order=desc",
  userIdPsdKey: "openmindsUserId",
  extraHeaders: { "x-user-ui-request": "1" },
};

const CLAIM_STATUS_URL = "https://openminds.one/claim/api/status";
const CLAIM_DAILY_URL = "https://openminds.one/claim/api/daily";
const CLAIM_HEADERS_BASE: Record<string, string> = {
  Accept: "application/json, text/plain, */*",
  Origin: "https://openminds.one",
  Referer: "https://openminds.one/claim/",
};
const MIN_CLAIMABLE_USD = 0.01;
const ALREADY_CLAIMED_RE = /(already|今日|已领|已領|已签到|已簽到|明天再来|明天再來)/i;

export type OpenMindsUpdatedCredentials = Sub2ApiUpdatedCredentials;
export type OpenMindsFallbackSession = Sub2ApiFallbackSession;
export type OpenMindsFallbackScanner = Sub2ApiFallbackScanner;
export type OpenMindsUsageOptions = Sub2ApiUsageOptions;
export type OpenMindsSessionInput = Sub2ApiSessionInput;
export type OpenMindsAccountProfile = Sub2ApiAccountProfile;
export type OpenMindsQuota = Sub2ApiQuota;
export type OpenMindsCheckinRaw = Sub2ApiCheckinRaw;

export interface OpenMindsAstraState {
  enabled: boolean;
  left: number;
  used: number;
  earned: number;
  todayUsed: number;
  baseUsd: number;
  ratio: number;
  since: string | null;
}

export interface OpenMindsClaimStatus {
  ok: boolean;
  canCheckin: boolean;
  checkedInToday: boolean;
  checkinDisabled?: boolean;
  balanceFull?: boolean;
  authError?: boolean;
  balance: number;
  targetUsd: number;
  usedToday: number;
  available: number;
  claimedAmount: number;
  email?: string | null;
  astra?: OpenMindsAstraState | null;
  message?: string;
  error?: string;
  updatedCredentials?: OpenMindsUpdatedCredentials;
}

export interface OpenMindsUsage {
  plan?: string;
  message?: string;
  noteType?: string;
  quotas?: Record<string, OpenMindsQuota>;
  raw?: OpenMindsCheckinRaw;
  updatedCredentials?: OpenMindsUpdatedCredentials;
}

export interface OpenMindsCheckinResult {
  ok: boolean;
  amount?: number;
  message: string;
  authError?: boolean;
  alreadyCheckedIn?: boolean;
  checkinDisabled?: boolean;
  balanceFull?: boolean;
  updatedCredentials?: OpenMindsUpdatedCredentials;
}

function claimHeaders(accessToken: string): Record<string, string> {
  return {
    ...CLAIM_HEADERS_BASE,
    Authorization: `Bearer ${accessToken}`,
  };
}

function isOpenAiGroupKey(item: Sub2ApiApiKeyItem): boolean {
  const platform = item?.group?.platform;
  if (typeof platform === "string" && platform.trim()) {
    return platform.trim().toLowerCase() === "openai";
  }
  return true;
}

/**
 * Fetch the newest active OpenAI-group API key from the authenticated account
 *
 * OpenMinds binds each API key to a single platform group, and the initial
 * integration targets /v1/responses on the OpenAI group
 *
 * @param accessToken dashboard session JWT
 * @param proxyOptions proxy configuration
 * @return active OpenAI-group API key or null when none exists
 */
export async function fetchOpenMindsActiveApiKey(
  accessToken: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
): Promise<string | null> {
  return fetchSub2ApiActiveApiKey(
    OPENMINDS_SITE,
    accessToken,
    proxyOptions,
    isOpenAiGroupKey,
  );
}

/**
 * Fetch the authenticated user's profile and main balance from GET /api/v1/auth/me
 * with automatic JWT refresh
 *
 * @param accessTokenOrSession dashboard JWT string or session credentials
 * @param proxyOptions proxy configuration
 * @param fallbackScanSession optional local browser session scanner
 * @return account identity and USD balance
 */
export async function fetchOpenMindsProfile(
  accessTokenOrSession: string | OpenMindsSessionInput,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  fallbackScanSession?: OpenMindsFallbackScanner,
): Promise<OpenMindsAccountProfile> {
  return fetchSub2ApiProfile(
    OPENMINDS_SITE,
    accessTokenOrSession,
    proxyOptions,
    fallbackScanSession,
  );
}

function parseAstraState(raw: unknown): OpenMindsAstraState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  if (obj.enabled === false) return null;

  return {
    enabled: true,
    left: Math.max(0, toFiniteNumber(obj.left, 0)),
    used: Math.max(0, toFiniteNumber(obj.used, 0)),
    earned: Math.max(0, toFiniteNumber(obj.earned, 0)),
    todayUsed: Math.max(0, toFiniteNumber(obj.today_used, 0)),
    baseUsd: Math.max(0, toFiniteNumber(obj.base_usd, 0)),
    ratio: Math.max(0, toFiniteNumber(obj.ratio, 0)),
    since: pickProfileString(obj.since),
  };
}

function parseClaimStatusPayload(payload: unknown): OpenMindsClaimStatus {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return {
      ok: false,
      canCheckin: false,
      checkedInToday: false,
      balance: 0,
      targetUsd: 0,
      usedToday: 0,
      available: 0,
      claimedAmount: 0,
      error: "Check-in status response could not be parsed.",
    };
  }

  const data = payload as Record<string, unknown>;
  const enabled = data.enabled !== false;
  const claimedToday = data.claimed_today === true;
  const available = Math.max(0, toFiniteNumber(data.available, 0));
  const balance = Math.max(0, toFiniteNumber(data.balance, 0));
  const targetUsd = Math.max(0, toFiniteNumber(data.target_usd, 0));
  const usedToday = Math.max(0, toFiniteNumber(data.used_today, 0));
  const claimedAmount = Math.max(0, toFiniteNumber(data.claimed_amount, 0));
  const email = pickProfileString(data.email);
  const astra = parseAstraState(data.astra);

  if (!enabled) {
    return {
      ok: true,
      canCheckin: false,
      checkedInToday: false,
      checkinDisabled: true,
      balance,
      targetUsd,
      usedToday,
      available,
      claimedAmount,
      email,
      astra,
      message: "Daily claim is paused",
    };
  }

  if (claimedToday) {
    return {
      ok: true,
      canCheckin: false,
      checkedInToday: true,
      balance,
      targetUsd,
      usedToday,
      available,
      claimedAmount,
      email,
      astra,
      message: claimedAmount > 0 ? `Claimed $${claimedAmount.toFixed(2)} today` : "Checked in today",
    };
  }

  if (available >= MIN_CLAIMABLE_USD) {
    return {
      ok: true,
      canCheckin: true,
      checkedInToday: false,
      balance,
      targetUsd,
      usedToday,
      available,
      claimedAmount,
      email,
      astra,
      message: `Claimable $${available.toFixed(2)}`,
    };
  }

  return {
    ok: true,
    canCheckin: false,
    checkedInToday: false,
    balanceFull: true,
    balance,
    targetUsd,
    usedToday,
    available,
    claimedAmount,
    email,
    astra,
    message: "Balance is already full; spend some quota first",
  };
}

async function fetchClaimStatusOnce(
  accessToken: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
): Promise<OpenMindsClaimStatus & { authRejected?: boolean }> {
  if (!accessToken) {
    return {
      ok: false,
      canCheckin: false,
      checkedInToday: false,
      authError: true,
      authRejected: true,
      balance: 0,
      targetUsd: 0,
      usedToday: 0,
      available: 0,
      claimedAmount: 0,
      error: "OpenMinds dashboard access token not configured.",
    };
  }

  try {
    const response = await proxyAwareFetch(
      CLAIM_STATUS_URL,
      { method: "GET", headers: claimHeaders(accessToken) },
      proxyOptions,
    );

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        canCheckin: false,
        checkedInToday: false,
        authError: true,
        authRejected: true,
        balance: 0,
        targetUsd: 0,
        usedToday: 0,
        available: 0,
        claimedAmount: 0,
        error: "OpenMinds dashboard access token invalid or expired.",
      };
    }

    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const msg =
        payload && typeof payload === "object"
          ? pickProfileString(
              (payload as Record<string, unknown>).error,
              (payload as Record<string, unknown>).message,
            ) || ""
          : "";
      return {
        ok: false,
        canCheckin: false,
        checkedInToday: false,
        balance: 0,
        targetUsd: 0,
        usedToday: 0,
        available: 0,
        claimedAmount: 0,
        error: msg || `OpenMinds check-in status API error (${response.status})`,
      };
    }

    return parseClaimStatusPayload(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      canCheckin: false,
      checkedInToday: false,
      balance: 0,
      targetUsd: 0,
      usedToday: 0,
      available: 0,
      claimedAmount: 0,
      error: `OpenMinds check-in status error: ${message}`,
    };
  }
}

/**
 * Query today's claim eligibility via GET /claim/api/status
 *
 * @param providerSpecificData connection metadata holding accessToken and optional refreshToken
 * @param proxyOptions proxy configuration
 * @param options optional browser fallback scanner
 * @return live claim availability and balances
 */
export async function getOpenMindsClaimStatus(
  providerSpecificData: Record<string, unknown> | null | undefined = null,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  options: OpenMindsUsageOptions = {},
): Promise<OpenMindsClaimStatus> {
  const session = readSub2ApiSessionFromPsd(OPENMINDS_SITE, providerSpecificData);
  if (!session.accessToken && !session.refreshToken) {
    return {
      ok: false,
      canCheckin: false,
      checkedInToday: false,
      authError: true,
      balance: 0,
      targetUsd: 0,
      usedToday: 0,
      available: 0,
      claimedAmount: 0,
      error: "OpenMinds dashboard access token not configured.",
    };
  }

  const run = await runSub2ApiWithSessionRecovery(
    OPENMINDS_SITE,
    session,
    proxyOptions,
    options.fallbackScanSession,
    (active) => fetchClaimStatusOnce(active.accessToken, proxyOptions),
  );

  if (run.authFailed && !run.result.error) {
    return {
      ok: false,
      canCheckin: false,
      checkedInToday: false,
      authError: true,
      balance: 0,
      targetUsd: 0,
      usedToday: 0,
      available: 0,
      claimedAmount: 0,
      error: run.error || "OpenMinds dashboard access token invalid or expired.",
      ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
    };
  }

  const { authRejected: _ignored, ...status } = run.result;
  return {
    ...status,
    ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
  };
}

function mergeClaimStatusIntoRaw(
  baseRaw: OpenMindsCheckinRaw,
  status: OpenMindsClaimStatus,
): OpenMindsCheckinRaw {
  const today = getLocalDateKey();
  const commonMeta: Record<string, unknown> = {
    ...(status.email ? { email: status.email } : {}),
    targetUsd: status.targetUsd,
    usedToday: status.usedToday,
    claimAvailable: status.available,
    ...(status.astra ? { astra: status.astra } : {}),
  };

  if (status.checkedInToday) {
    return {
      ...baseRaw,
      ...commonMeta,
      canCheckin: false,
      checkedInToday: true,
      checkinDisabled: false,
      checkinUnavailableReason: null,
      checkinStatusError: null,
      lastCheckinDate: today,
      lastCheckinOk: true,
      lastCheckinMessage: status.message || baseRaw.lastCheckinMessage || "Checked in today",
    };
  }

  if (status.checkinDisabled) {
    return {
      ...baseRaw,
      ...commonMeta,
      canCheckin: false,
      checkedInToday: false,
      checkinDisabled: true,
      checkinDisabledReason: status.message || "Daily claim is paused",
      checkinUnavailableReason: null,
      checkinStatusError: null,
    };
  }

  if (status.canCheckin) {
    return {
      ...baseRaw,
      ...commonMeta,
      canCheckin: true,
      checkedInToday: false,
      checkinDisabled: false,
      checkinUnavailableReason: null,
      checkinStatusError: null,
      lastCheckinDate: null,
      lastCheckinOk: null,
      lastCheckinMessage: null,
    };
  }

  // Balance already equals or exceeds target_usd: keep today unlocked for later refills
  return {
    ...baseRaw,
    ...commonMeta,
    canCheckin: false,
    checkedInToday: false,
    checkinDisabled: false,
    checkinUnavailableReason:
      status.message || "Balance is already full; spend some quota first",
    checkinStatusError: null,
    lastCheckinDate: null,
    lastCheckinOk: null,
    lastCheckinMessage: null,
  };
}

/**
 * Fetch OpenMinds balances (main daily-refillable balance and cumulative Astra balance)
 * alongside live /claim/api/status eligibility, rotating JWTs when expired
 *
 * @param providerSpecificData connection metadata holding accessToken and optional refreshToken
 * @param proxyOptions proxy configuration
 * @param options optional browser fallback scanner
 * @return dual-balance usage summary for the dashboard
 */
export async function getOpenMindsUsage(
  providerSpecificData: Record<string, unknown> | null | undefined = null,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  options: OpenMindsUsageOptions = {},
): Promise<OpenMindsUsage> {
  const baseRaw = extractSub2ApiCheckinState(providerSpecificData);
  const session = readSub2ApiSessionFromPsd(OPENMINDS_SITE, providerSpecificData);
  if (!session.accessToken && !session.refreshToken) {
    return {
      plan: "OpenMinds",
      message: "OpenMinds dashboard access token not configured.",
      noteType: "credentials",
      raw: baseRaw,
    };
  }

  try {
    const run = await runSub2ApiWithSessionRecovery(
      OPENMINDS_SITE,
      session,
      proxyOptions,
      options.fallbackScanSession,
      async (active) => {
        const claimStatus = await fetchClaimStatusOnce(active.accessToken, proxyOptions);
        if (claimStatus.ok || claimStatus.authRejected) {
          return {
            authRejected: Boolean(claimStatus.authRejected),
            claimStatus,
            profile: null as Sub2ApiAccountProfile | null,
          };
        }
        // Fallback to /api/v1/auth/me so main balance still renders when /claim is temporarily down
        const profile = await fetchSub2ApiProfileOnce(
          OPENMINDS_SITE,
          active.accessToken,
          proxyOptions,
        );
        return {
          authRejected: Boolean(profile.authRejected),
          claimStatus,
          profile,
        };
      },
    );

    if (run.authFailed && !run.result.claimStatus?.ok && !run.result.profile?.ok) {
      return {
        plan: "OpenMinds",
        message: run.error || "OpenMinds dashboard access token invalid or expired.",
        noteType: "auth",
        raw: baseRaw,
        ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
      };
    }

    const { claimStatus, profile } = run.result;
    if (claimStatus.ok) {
      const quotas: Record<string, OpenMindsQuota> = {
        "Available Balance": makeUsdBalanceQuota(claimStatus.balance),
      };
      if (claimStatus.astra) {
        quotas["Astra Balance"] = makeUsdBalanceQuota(claimStatus.astra.left);
      }

      return {
        plan: "OpenMinds",
        quotas,
        raw: mergeClaimStatusIntoRaw(baseRaw, claimStatus),
        ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
      };
    }

    if (profile?.ok) {
      return {
        plan: "OpenMinds",
        quotas: {
          "Available Balance": makeUsdBalanceQuota(profile.balance),
        },
        raw: {
          ...baseRaw,
          ...(profile.email ? { email: profile.email } : {}),
          ...(profile.username ? { username: profile.username } : {}),
          canCheckin: false,
          checkinDisabled: false,
          checkinStatusError: claimStatus.error || "Failed to query check-in status",
        },
        ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
      };
    }

      const message = profile?.message || claimStatus.error || "OpenMinds balance API error.";
      const noteType =
        claimStatus.authError
          ? "auth"
          : profile?.noteType || "unavailable";
      return {
        plan: "OpenMinds",
        message: claimStatus.authError ? claimStatus.error || message : message,
        noteType,
        raw: baseRaw,
        ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
      };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      plan: "OpenMinds",
      message: `OpenMinds balance error: ${message}`,
      noteType: "unavailable",
      raw: baseRaw,
    };
  }
}

async function performClaimOnce(
  accessToken: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
): Promise<OpenMindsCheckinResult & { authRejected?: boolean }> {
  const status = await fetchClaimStatusOnce(accessToken, proxyOptions);
  if (status.authError) {
    return {
      ok: false,
      message: status.error || "OpenMinds dashboard access token invalid or expired.",
      authError: true,
      authRejected: true,
    };
  }
  if (status.checkedInToday) {
    return {
      ok: true,
      message: status.message || "Checked in today",
      alreadyCheckedIn: true,
    };
  }
  if (status.checkinDisabled) {
    return {
      ok: false,
      checkinDisabled: true,
      message: status.message || "Daily claim is paused",
    };
  }
  if (status.balanceFull) {
    return {
      ok: false,
      balanceFull: true,
      message: status.message || "Balance is already full; spend some quota first",
    };
  }
  if (!status.ok || !status.canCheckin) {
    return {
      ok: false,
      message: status.error || "Check-in is currently unavailable",
    };
  }

  try {
    const response = await proxyAwareFetch(
      CLAIM_DAILY_URL,
      { method: "POST", headers: { ...claimHeaders(accessToken), "Content-Length": "0" } },
      proxyOptions,
    );

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        message: "OpenMinds dashboard access token invalid or expired.",
        authError: true,
        authRejected: true,
      };
    }

    const payload = (await response.json().catch(() => null)) as
      | { amount?: unknown; error?: unknown; message?: unknown }
      | null;

    const rawMessage =
      pickProfileString(payload?.error, payload?.message) || "";
    const alreadyCheckedIn = ALREADY_CLAIMED_RE.test(rawMessage);

    if (alreadyCheckedIn) {
      return {
        ok: true,
        message: rawMessage || "Checked in today",
        alreadyCheckedIn: true,
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        message: rawMessage || `OpenMinds check-in API error (${response.status})`,
      };
    }

    const amount = Math.max(0, toFiniteNumber(payload?.amount, 0));
    return {
      ok: true,
      amount,
      message: amount > 0 ? `Claimed $${amount.toFixed(2)}` : "Checked in today",
      alreadyCheckedIn: false,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `OpenMinds check-in error: ${message}` };
  }
}

/**
 * Check claim eligibility via GET /claim/api/status and claim today's refill
 * via POST /claim/api/daily when available
 *
 * Returns balanceFull=true without locking the local calendar day when the
 * balance already equals or exceeds target_usd so later ticks can retry after
 * some quota is spent
 *
 * @param providerSpecificData connection metadata holding accessToken and optional refreshToken
 * @param proxyOptions proxy configuration
 * @param options optional browser fallback scanner
 * @return structured claim outcome
 */
export async function checkinOpenMinds(
  providerSpecificData: Record<string, unknown> | null | undefined = null,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  options: OpenMindsUsageOptions = {},
): Promise<OpenMindsCheckinResult> {
  const session = readSub2ApiSessionFromPsd(OPENMINDS_SITE, providerSpecificData);
  if (!session.accessToken && !session.refreshToken) {
    return {
      ok: false,
      message: "OpenMinds dashboard access token not configured.",
      authError: true,
    };
  }

  const run = await runSub2ApiWithSessionRecovery(
    OPENMINDS_SITE,
    session,
    proxyOptions,
    options.fallbackScanSession,
    (active) => performClaimOnce(active.accessToken, proxyOptions),
  );

  if (run.authFailed && !run.result.message) {
    return {
      ok: false,
      message: run.error || "OpenMinds dashboard access token invalid or expired.",
      authError: true,
      ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
    };
  }

  const { authRejected: _ignored, ...outcome } = run.result;
  return {
    ...outcome,
    ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
  };
}
