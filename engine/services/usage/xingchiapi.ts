/**
 * XingchiAPI (xingchiapi.com) — sub2api gateway wallet and daily check-in
 *
 * Endpoints authenticate with the dashboard session JWT stored in
 * providerSpecificData.accessToken and rotate via refresh_token
 *
 *   POST /api/v1/auth/refresh
 *   GET  /api/v1/auth/me
 *   GET  /api/v1/user/checkin
 *   POST /api/v1/user/checkin
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import {
  buildSub2ApiAuthHeaders,
  extractSub2ApiCheckinState,
  fetchSub2ApiActiveApiKey,
  fetchSub2ApiProfile,
  fetchSub2ApiProfileOnce,
  getLocalDateKey,
  makeUsdBalanceQuota,
  readSub2ApiSessionFromPsd,
  runSub2ApiWithSessionRecovery,
  type Sub2ApiAccountProfile,
  type Sub2ApiBalanceData,
  type Sub2ApiCheckinRaw,
  type Sub2ApiFallbackScanner,
  type Sub2ApiFallbackSession,
  type Sub2ApiQuota,
  type Sub2ApiSessionInput,
  type Sub2ApiSiteConfig,
  type Sub2ApiUpdatedCredentials,
  type Sub2ApiUsageOptions,
} from "./sub2api.js";

const XINGCHI_SITE: Sub2ApiSiteConfig = {
  siteKey: "xingchiapi",
  label: "XingchiAPI",
  origin: "https://xingchiapi.com",
  referer: "https://xingchiapi.com/dashboard",
  keysReferer: "https://xingchiapi.com/keys",
  meUrl: "https://xingchiapi.com/api/v1/auth/me",
  refreshUrl: "https://xingchiapi.com/api/v1/auth/refresh",
  apiKeysUrl:
    "https://xingchiapi.com/api/v1/keys?page=1&page_size=20&sort_by=created_at&sort_order=desc" +
    "&timezone=Asia%2FShanghai",
  userIdPsdKey: "xingchiUserId",
  // The site rejects requests that do not look like its own dashboard sending them
  extraHeaders: { "x-user-ui-request": "1" },
};

const CHECKIN_URL = "https://xingchiapi.com/api/v1/user/checkin";
const ALREADY_CHECKED_IN_RE = /(already|今日|已签到|已簽到|重复)/i;

const CHECKED_IN_BOOL_KEYS = [
  "checked_in",
  "checkedIn",
  "already_checked_in",
  "alreadyCheckedIn",
  "is_checked_in",
  "isCheckedIn",
  "today_checked_in",
  "todayCheckedIn",
  "today_checked",
  "todayChecked",
  "checked_today",
  "checkedToday",
  "has_checked_in",
  "hasCheckedIn",
  "claimed",
  "claimed_today",
  "claimedToday",
  "signed",
  "is_signed",
  "isSigned",
];

const CAN_CHECKIN_BOOL_KEYS = [
  "can_checkin",
  "canCheckin",
  "can_check_in",
  "canCheckIn",
  "can_sign",
  "canSign",
  "available",
];

const CHECKIN_ENABLED_BOOL_KEYS = [
  "enabled",
  "checkin_enabled",
  "checkinEnabled",
];

const CHECKIN_DATE_KEYS = [
  "today_checkin_date",
  "todayCheckinDate",
  "last_checkin_date",
  "lastCheckinDate",
  "checkin_date",
  "checkinDate",
  "checked_in_at",
  "checkedInAt",
  "last_checkin_at",
  "lastCheckinAt",
  "checkin_at",
  "checkinAt",
];

export type XingchiapiBalanceData = Sub2ApiBalanceData;
export type XingchiapiUpdatedCredentials = Sub2ApiUpdatedCredentials;
export type XingchiapiFallbackSession = Sub2ApiFallbackSession;
export type XingchiapiFallbackScanner = Sub2ApiFallbackScanner;
export type XingchiapiUsageOptions = Sub2ApiUsageOptions;
export type XingchiapiSessionInput = Sub2ApiSessionInput;
export type XingchiapiAccountProfile = Sub2ApiAccountProfile;
export type XingchiapiQuota = Sub2ApiQuota;
export type XingchiapiCheckinRaw = Sub2ApiCheckinRaw;

export interface XingchiapiUsage {
  plan?: string;
  message?: string;
  noteType?: string;
  quotas?: Record<string, XingchiapiQuota>;
  /** Today's check-in state so the card only enables check-in when allowed */
  raw?: XingchiapiCheckinRaw;
  updatedCredentials?: XingchiapiUpdatedCredentials;
}

export interface XingchiapiCheckinStatus {
  ok: boolean;
  canCheckin: boolean;
  checkedInToday: boolean;
  checkinDisabled?: boolean;
  authError?: boolean;
  message?: string;
  error?: string;
  updatedCredentials?: XingchiapiUpdatedCredentials;
}

export interface XingchiapiCheckinResult {
  ok: boolean;
  code?: number | string;
  message: string;
  /** True when the JWT is invalid or expired so callers can prompt re-linking */
  authError?: boolean;
  /** True when the site answered "already checked in" rather than granting */
  alreadyCheckedIn?: boolean;
  updatedCredentials?: XingchiapiUpdatedCredentials;
}

function authHeaders(accessToken: string) {
  return buildSub2ApiAuthHeaders(XINGCHI_SITE, accessToken);
}

/**
 * Fetch the newest active API key from the authenticated dashboard account
 *
 * @param accessToken dashboard session JWT
 * @param proxyOptions proxy configuration
 * @return active API key or null when the response has no usable key
 */
export async function fetchXingchiapiActiveApiKey(
  accessToken: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
): Promise<string | null> {
  return fetchSub2ApiActiveApiKey(XINGCHI_SITE, accessToken, proxyOptions);
}

function findFirstBoolean(obj: Record<string, unknown>, keys: string[]): boolean | null {
  for (const key of keys) {
    if (typeof obj[key] === "boolean") {
      return obj[key] as boolean;
    }
  }
  return null;
}

function extractCalendarDate(value: unknown): string | null {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (!trimmed) return null;
    const prefixMatch = trimmed.match(/^(\d{4}-\d{2}-\d{2})/);
    if (prefixMatch && !trimmed.includes("T")) {
      return prefixMatch[1];
    }
    const parsed = new Date(trimmed);
    if (Number.isFinite(parsed.getTime())) {
      return getLocalDateKey(parsed);
    }
    return prefixMatch ? prefixMatch[1] : null;
  }
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    const ms = value < 1e12 ? value * 1000 : value;
    return getLocalDateKey(new Date(ms));
  }
  return null;
}

function parseCheckinStatusPayload(payload: unknown, today = getLocalDateKey()): XingchiapiCheckinStatus {
  if (!payload || typeof payload !== "object") {
    return {
      ok: false,
      canCheckin: false,
      checkedInToday: false,
      error: "Check-in status response could not be parsed.",
    };
  }

  const root = payload as Record<string, unknown>;
  const rootMsg = typeof root.message === "string" ? root.message.trim() : "";

  if (root.code !== undefined && root.code !== 0 && root.code !== "0") {
    if (ALREADY_CHECKED_IN_RE.test(rootMsg)) {
      return {
        ok: true,
        canCheckin: false,
        checkedInToday: true,
        message: rootMsg || "Checked in today",
      };
    }
    return {
      ok: false,
      canCheckin: false,
      checkedInToday: false,
      error: rootMsg || `XingchiAPI check-in status API error (${String(root.code)})`,
    };
  }

  const data =
    root.data && typeof root.data === "object" && !Array.isArray(root.data)
      ? (root.data as Record<string, unknown>)
      : root;
  const dataMsg = typeof data.message === "string" ? data.message.trim() : "";
  const rawMsg = dataMsg || rootMsg;
  const referenceToday = extractCalendarDate(data.today ?? data.current_date ?? data.date) || today;

  const explicitCheckedIn = findFirstBoolean(data, CHECKED_IN_BOOL_KEYS);
  const explicitCanCheckin = findFirstBoolean(data, CAN_CHECKIN_BOOL_KEYS);
  const explicitEnabled = findFirstBoolean(data, CHECKIN_ENABLED_BOOL_KEYS);
  const disabledByFlag = explicitEnabled === false;

  const statusText = typeof data.status === "string" ? data.status.trim().toLowerCase() : "";
  const statusCheckedIn = /^(checked_in|already_checked_in|checked|done|completed|claimed|signed)$/.test(statusText);
  const statusCanCheckin = /^(can_checkin|available|pending|unclaimed|ready)$/.test(statusText);

  let dateMatchesToday = false;
  let dateBeforeToday = false;
  let hasExplicitNullDate = false;

  for (const key of CHECKIN_DATE_KEYS) {
    if (!(key in data)) continue;
    const rawVal = data[key];
    if (rawVal === null || rawVal === "") {
      hasExplicitNullDate = true;
      continue;
    }
    const dateKey = extractCalendarDate(rawVal);
    if (!dateKey) continue;
    if (dateKey === referenceToday) {
      dateMatchesToday = true;
      break;
    }
    if (dateKey < referenceToday) {
      dateBeforeToday = true;
    }
  }

  if (
    explicitCheckedIn === true ||
    statusCheckedIn ||
    dateMatchesToday ||
    ALREADY_CHECKED_IN_RE.test(rawMsg)
  ) {
    return {
      ok: true,
      canCheckin: false,
      checkedInToday: true,
      message: rawMsg || "Checked in today",
    };
  }

  if (disabledByFlag) {
    return {
      ok: true,
      canCheckin: false,
      checkedInToday: false,
      checkinDisabled: true,
      message: rawMsg || "Daily check-in is disabled for this account",
    };
  }

  if (explicitCanCheckin === false) {
    return {
      ok: true,
      canCheckin: false,
      checkedInToday: true,
      message: rawMsg || "Checked in today",
    };
  }

  if (
    explicitCanCheckin === true ||
    explicitCheckedIn === false ||
    statusCanCheckin ||
    dateBeforeToday ||
    hasExplicitNullDate
  ) {
    return {
      ok: true,
      canCheckin: true,
      checkedInToday: false,
      ...(rawMsg ? { message: rawMsg } : {}),
    };
  }

  return {
    ok: true,
    canCheckin: false,
    checkedInToday: false,
    ...(rawMsg ? { message: rawMsg } : {}),
  };
}

async function fetchCheckinStatusOnce(
  accessToken: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
): Promise<XingchiapiCheckinStatus & { authRejected?: boolean }> {
  if (!accessToken) {
    return {
      ok: false,
      canCheckin: false,
      checkedInToday: false,
      authError: true,
      authRejected: true,
      error: "XingchiAPI dashboard access token not configured.",
    };
  }

  try {
    const response = await proxyAwareFetch(
      CHECKIN_URL,
      { method: "GET", headers: authHeaders(accessToken) },
      proxyOptions,
    );

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        canCheckin: false,
        checkedInToday: false,
        authError: true,
        authRejected: true,
        error: "XingchiAPI dashboard access token invalid or expired.",
      };
    }

    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const msg =
        payload && typeof payload === "object" && typeof (payload as Record<string, unknown>).message === "string"
          ? String((payload as Record<string, unknown>).message).trim()
          : "";
      if (msg && ALREADY_CHECKED_IN_RE.test(msg)) {
        return {
          ok: true,
          canCheckin: false,
          checkedInToday: true,
          message: msg,
        };
      }
      return {
        ok: false,
        canCheckin: false,
        checkedInToday: false,
        error: msg || `XingchiAPI check-in status API error (${response.status})`,
      };
    }

    return parseCheckinStatusPayload(payload);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      canCheckin: false,
      checkedInToday: false,
      error: `XingchiAPI check-in status error: ${message}`,
    };
  }
}

/**
 * Query today's check-in availability via GET /api/v1/user/checkin
 *
 * @param providerSpecificData connection metadata holding accessToken and optional refreshToken
 * @param proxyOptions proxy configuration
 * @param options optional browser fallback scanner
 * @return check-in availability and whether today's grant has already been claimed
 */
export async function getXingchiapiCheckinStatus(
  providerSpecificData: Record<string, unknown> | null | undefined = null,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  options: XingchiapiUsageOptions = {},
): Promise<XingchiapiCheckinStatus> {
  const session = readSub2ApiSessionFromPsd(XINGCHI_SITE, providerSpecificData);
  if (!session.accessToken && !session.refreshToken) {
    return {
      ok: false,
      canCheckin: false,
      checkedInToday: false,
      authError: true,
      error: "XingchiAPI dashboard access token not configured.",
    };
  }

  const run = await runSub2ApiWithSessionRecovery(
    XINGCHI_SITE,
    session,
    proxyOptions,
    options.fallbackScanSession,
    (active) => fetchCheckinStatusOnce(active.accessToken, proxyOptions),
  );

  if (run.authFailed && !run.result.error) {
    return {
      ok: false,
      canCheckin: false,
      checkedInToday: false,
      authError: true,
      error: run.error || "XingchiAPI dashboard access token invalid or expired.",
      ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
    };
  }

  const { authRejected: _ignored, ...status } = run.result;
  return {
    ...status,
    ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
  };
}

function mergeCheckinStatusIntoRaw(
  raw: XingchiapiCheckinRaw,
  status: XingchiapiCheckinStatus,
): XingchiapiCheckinRaw {
  const today = getLocalDateKey();
  if (status.ok) {
    if (status.checkedInToday) {
      return {
        ...raw,
        canCheckin: false,
        checkedInToday: true,
        checkinDisabled: false,
        checkinStatusError: null,
        lastCheckinDate: today,
        lastCheckinOk: true,
        lastCheckinMessage: status.message || raw.lastCheckinMessage || "Checked in today",
      };
    }
    if (status.canCheckin) {
      return {
        ...raw,
        canCheckin: true,
        checkedInToday: false,
        checkinDisabled: false,
        checkinStatusError: null,
        lastCheckinDate: null,
        lastCheckinOk: null,
        lastCheckinMessage: null,
      };
    }
    if (status.checkinDisabled) {
      return {
        ...raw,
        canCheckin: false,
        checkedInToday: false,
        checkinDisabled: true,
        checkinStatusError: null,
      };
    }
    return {
      ...raw,
      canCheckin: false,
      checkedInToday: raw.lastCheckinDate === today && raw.lastCheckinOk === true,
      checkinDisabled: false,
      checkinStatusError: null,
    };
  }

  return {
    ...raw,
    canCheckin: false,
    checkinDisabled: false,
    checkinStatusError: status.error || "Failed to query check-in status",
    checkedInToday: raw.lastCheckinDate === today && raw.lastCheckinOk === true ? true : null,
  };
}

/**
 * Fetch the authenticated user's profile and USD balances from GET /api/v1/auth/me,
 * rotating the access JWT when expired or close to expiry
 *
 * @param accessTokenOrSession dashboard JWT string or session credentials
 * @param proxyOptions proxy configuration
 * @return account identity and USD balances
 */
export async function fetchXingchiapiProfile(
  accessTokenOrSession: string | XingchiapiSessionInput,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
): Promise<XingchiapiAccountProfile> {
  return fetchSub2ApiProfile(XINGCHI_SITE, accessTokenOrSession, proxyOptions);
}

/**
 * Fetch account balances (balance, frozen_balance, dedicated_balance in USD)
 * alongside live daily check-in availability, refreshing the JWT when needed
 *
 * @param providerSpecificData connection metadata holding accessToken and optional refreshToken
 * @param proxyOptions proxy configuration
 * @param options optional browser fallback scanner
 * @return usage summary understood by the dashboard
 */
export async function getXingchiapiUsage(
  providerSpecificData: Record<string, unknown> | null | undefined = null,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  options: XingchiapiUsageOptions = {},
): Promise<XingchiapiUsage> {
  const baseRaw = extractSub2ApiCheckinState(providerSpecificData);
  const session = readSub2ApiSessionFromPsd(XINGCHI_SITE, providerSpecificData);
  if (!session.accessToken && !session.refreshToken) {
    return {
      plan: "星驰API",
      message: "XingchiAPI dashboard access token not configured.",
      noteType: "credentials",
      raw: baseRaw,
    };
  }

  try {
    const run = await runSub2ApiWithSessionRecovery(
      XINGCHI_SITE,
      session,
      proxyOptions,
      options.fallbackScanSession,
      async (active) => {
        const [profile, checkinStatus] = await Promise.all([
          fetchSub2ApiProfileOnce(XINGCHI_SITE, active.accessToken, proxyOptions),
          fetchCheckinStatusOnce(active.accessToken, proxyOptions),
        ]);
        const authRejected = Boolean(profile.authRejected || checkinStatus.authRejected);
        return { authRejected, profile, checkinStatus };
      },
    );

    if (run.authFailed && !run.result.profile) {
      return {
        plan: "星驰API",
        message: run.error || "XingchiAPI dashboard access token invalid or expired.",
        noteType: "auth",
        raw: baseRaw,
        ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
      };
    }

    const { profile, checkinStatus } = run.result;
    const raw = mergeCheckinStatusIntoRaw(baseRaw, checkinStatus);

    if (!profile.ok) {
      return {
        plan: "星驰API",
        message: profile.message || "XingchiAPI balance API error.",
        noteType: profile.noteType || "unavailable",
        raw,
        ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
      };
    }

    const quotas: Record<string, XingchiapiQuota> = {
      "Available Balance": makeUsdBalanceQuota(profile.balance),
      "Frozen Balance": makeUsdBalanceQuota(profile.frozenBalance),
      "Dedicated Balance": makeUsdBalanceQuota(profile.dedicatedBalance),
    };

    const enrichedRaw: XingchiapiCheckinRaw = {
      ...raw,
      ...(profile.email ? { email: profile.email } : {}),
      ...(profile.username ? { username: profile.username } : {}),
    };

    return {
      plan: "星驰API",
      quotas,
      raw: enrichedRaw,
      ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      plan: "星驰API",
      message: `XingchiAPI balance error: ${message}`,
      noteType: "unavailable",
      raw: baseRaw,
    };
  }
}

async function performCheckinOnce(
  accessToken: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
): Promise<XingchiapiCheckinResult & { authRejected?: boolean }> {
  const status = await fetchCheckinStatusOnce(accessToken, proxyOptions);
  if (status.authError) {
    return {
      ok: false,
      message: status.error || "XingchiAPI dashboard access token invalid or expired.",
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
      message: status.message || "Daily check-in is disabled for this account",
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
      CHECKIN_URL,
      { method: "POST", headers: { ...authHeaders(accessToken), "Content-Length": "0" } },
      proxyOptions,
    );

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        message: "XingchiAPI dashboard access token invalid or expired.",
        authError: true,
        authRejected: true,
      };
    }

    const payload = (await response.json().catch(() => null)) as
      | { code?: number | string; message?: string }
      | null;

    const rawMessage = String(payload?.message || "").trim();
    const alreadyCheckedIn = ALREADY_CHECKED_IN_RE.test(rawMessage);

    // Some deployments return HTTP 400/409 with "already checked in today" — treat as completed
    if (alreadyCheckedIn) {
      return {
        ok: true,
        code: payload?.code,
        message: rawMessage || "Checked in today",
        alreadyCheckedIn: true,
      };
    }

    if (!response.ok) {
      return {
        ok: false,
        code: payload?.code,
        message: rawMessage || `XingchiAPI check-in API error (${response.status})`,
      };
    }

    const ok = payload?.code === 0 || payload?.code === "0";
    return {
      ok,
      code: payload?.code,
      message: rawMessage || "Checked in today",
      alreadyCheckedIn: false,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `XingchiAPI check-in error: ${message}` };
  }
}

/**
 * Check availability first via GET /api/v1/user/checkin and claim today's check-in once
 *
 * @param providerSpecificData connection metadata holding accessToken and optional refreshToken
 * @param proxyOptions proxy configuration
 * @param options optional browser fallback scanner
 * @return structured outcome; callers decide whether to retry tomorrow
 */
export async function checkinXingchiapi(
  providerSpecificData: Record<string, unknown> | null | undefined = null,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  options: XingchiapiUsageOptions = {},
): Promise<XingchiapiCheckinResult> {
  const session = readSub2ApiSessionFromPsd(XINGCHI_SITE, providerSpecificData);
  if (!session.accessToken && !session.refreshToken) {
    return {
      ok: false,
      message: "XingchiAPI dashboard access token not configured.",
      authError: true,
    };
  }

  const run = await runSub2ApiWithSessionRecovery(
    XINGCHI_SITE,
    session,
    proxyOptions,
    options.fallbackScanSession,
    (active) => performCheckinOnce(active.accessToken, proxyOptions),
  );

  if (run.authFailed && !run.result.message) {
    return {
      ok: false,
      message: run.error || "XingchiAPI dashboard access token invalid or expired.",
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
