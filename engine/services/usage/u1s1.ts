/**
 * u1s1 quota reader (u1s1.dev international, u1s1app.com China)
 *
 * The account endpoint authenticates with the dashboard session JWT rather than
 * the inference API key, so the token lives in providerSpecificData.accessToken
 * like the other dashboard-session providers. The two sites are separate
 * accounts with separate balances, so the site selects the host.
 *
 *   GET /api/me   cookie: u1s1_session=<jwt>
 *
 * Response layout used here (only fields this module reads are listed):
 *   quota.remaining_usd            wallet balance in USD
 *   quota.daily_free_*             daily allowance, reset at 16:00Z (00:00 +08:00)
 *   packages[]                     usage packs in tokens, each with its own expiry
 *   login_checkin.claimed_today    whether today's check-in was already collected
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { toFiniteNumber } from "./shared.js";

export type U1s1Site = "global" | "cn";

const SITE_HOSTS: Record<U1s1Site, string> = {
  global: "https://u1s1.dev",
  cn: "https://u1s1app.com",
};

const SITE_LABELS: Record<U1s1Site, string> = {
  global: "u1s1",
  cn: "u1s1 CN",
};

const ME_PATH = "/api/me";
const REQUEST_TIMEOUT_MS = 15000;
const SESSION_COOKIE = "u1s1_session";

export interface U1s1Quota {
  used: number;
  total: number;
  remaining: number;
  remainingPercentage: number;
  resetAt: string | null;
  unlimited: false;
  isCreditBalance?: boolean;
  currency?: string;
}

export interface U1s1Usage {
  plan: string;
  quotas?: Record<string, U1s1Quota>;
  message?: string;
  noteType?: string;
  raw?: Record<string, unknown>;
}

export interface U1s1AccountProfile {
  ok: boolean;
  authError?: boolean;
  noteType?: "credentials" | "auth" | "unavailable" | "parse";
  message?: string;
  userId?: string | null;
  email?: string | null;
  username?: string | null;
  balance: number;
}

/**
 * Accept either a bare JWT or a pasted cookie string, so a user who copies the
 * whole Cookie header from devtools does not have to trim it by hand
 *
 * @param raw value from the connection's session field
 * @return bare session token
 */
export function normalizeU1s1Session(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const text = raw.trim();
  if (!text) return "";
  const fromCookie = text.match(new RegExp(`${SESSION_COOKIE}=([^;\\s]+)`));
  return (fromCookie ? fromCookie[1] : text).trim();
}

function readSession(providerSpecificData: Record<string, unknown> | null | undefined): string {
  const candidates = [
    providerSpecificData?.accessToken,
    providerSpecificData?.u1s1Session,
    providerSpecificData?.session,
  ];
  for (const candidate of candidates) {
    const value = normalizeU1s1Session(candidate);
    if (value) return value;
  }
  return "";
}

function pickProfileString(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

function decodeJwtUserId(token: string): string | null {
  try {
    const segment = token.split(".")[1];
    if (!segment) return null;
    const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
    const parsed = JSON.parse(Buffer.from(base64, "base64").toString("utf8"));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    return pickProfileString(parsed.sub, parsed.user_id, parsed.userId, parsed.uid, parsed.id);
  } catch {
    return null;
  }
}

/**
 * Normalise the site's "YYYY-MM-DD HH:mm:ss" wall clock (Asia/Shanghai) into an
 * ISO instant so the panel can render a countdown without knowing the timezone
 *
 * @param value raw timestamp from the site
 * @return ISO string or null when absent/unparsable
 */
function toIsoInstant(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (!text) return null;
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) {
    return `${text.replace(" ", "T")}+08:00`;
  }
  const parsed = Date.parse(text);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function makeQuota(
  used: number,
  total: number,
  remaining: number,
  resetAt: string | null,
): U1s1Quota {
  const safeTotal = Math.max(0, total);
  const safeRemaining = Math.max(0, remaining);
  return {
    used: Math.max(0, used),
    total: safeTotal,
    remaining: safeRemaining,
    remainingPercentage: safeTotal > 0 ? Math.round((safeRemaining / safeTotal) * 100) : 0,
    resetAt,
    unlimited: false,
  };
}

function makeUsdBalanceQuota(amount: number): U1s1Quota {
  const safe = Math.max(0, amount);
  return {
    ...makeQuota(0, safe, safe, null),
    isCreditBalance: true,
    currency: "USD",
  };
}

interface U1s1PackageGroup {
  label: string;
  count: number;
  used: number;
  total: number;
  remaining: number;
  earliestActiveResetAt: string | null;
  earliestAnyResetAt: string | null;
}

function pickEarliestIso(current: string | null, candidate: string | null): string | null {
  if (!candidate) return current;
  if (!current) return candidate;
  const currentMs = Date.parse(current);
  const candidateMs = Date.parse(candidate);
  if (Number.isFinite(candidateMs) && Number.isFinite(currentMs)) {
    return candidateMs < currentMs ? candidate : current;
  }
  return current;
}

function resolvePackageGroup(item: any): { key: string; label: string } {
  const kind = typeof item?.kind === "string" ? item.kind.trim() : "";
  const lowerKind = kind.toLowerCase();
  const note = typeof item?.note === "string" ? item.note.trim() : "";

  if (lowerKind === "login_checkin" || /^登录打卡/.test(note)) {
    return { key: "kind:login_checkin", label: "登录打卡赠送" };
  }
  if (lowerKind.includes("streak") || /连续打卡|连签/.test(note)) {
    return { key: "kind:checkin_streak", label: "连续打卡奖励" };
  }
  if (lowerKind === "invite" || /^邀请(?:奖励|赠送)/.test(note)) {
    return { key: "kind:invite", label: "邀请赠送" };
  }
  if (lowerKind === "signup" || lowerKind === "register" || /^(?:注册|新人)(?:奖励|赠送)/.test(note)) {
    return { key: "kind:signup", label: "注册赠送" };
  }

  const fallbackLabel = note || kind || "pack";
  return {
    key: `other:${lowerKind || "pack"}:${fallbackLabel}`,
    label: fallbackLabel,
  };
}

/**
 * Turn a /api/me payload into the quota shape the panel renders
 *
 * Exported separately so it can be unit tested against a recorded payload
 * without any network access.
 *
 * @param payload parsed /api/me body
 * @param site which site produced the payload (labels only)
 * @return normalised usage payload
 */
export function parseU1s1Me(payload: Record<string, any>, site: U1s1Site): U1s1Usage {
  const quota = (payload?.quota || {}) as Record<string, unknown>;
  const packages = Array.isArray(payload?.packages) ? payload.packages : [];
  const checkin = (payload?.login_checkin || {}) as Record<string, unknown>;

  const quotas: Record<string, U1s1Quota> = {};

  const balanceUsd = toFiniteNumber(quota.remaining_usd);
  // Match the row name every balance-based provider uses, so the panel renders
  // the localized "Available Balance" label instead of a raw key
  quotas["Available Balance"] = makeUsdBalanceQuota(balanceUsd);

  const dailyFreeTotal = toFiniteNumber(quota.daily_free_usd);
  const dailyFreeRemaining = toFiniteNumber(quota.daily_free_remaining_usd);
  if (dailyFreeTotal > 0 || dailyFreeRemaining > 0) {
    quotas["Daily Free"] = {
      ...makeQuota(
        toFiniteNumber(quota.daily_free_used_usd),
        dailyFreeTotal,
        dailyFreeRemaining,
        toIsoInstant(quota.daily_free_resets_at),
      ),
      isCreditBalance: true,
      currency: "USD",
    };
  }

  // Group recurring reward packs (daily check-in, streak bonuses, invite gifts)
  // the same way the provider console aggregates them so the card does not grow unboundedly
  const groupedPackages = new Map<string, U1s1PackageGroup>();
  for (const item of packages) {
    const { key, label } = resolvePackageGroup(item);
    const total = toFiniteNumber(item?.total_tokens);
    const used = toFiniteNumber(item?.used_tokens);
    const remaining = toFiniteNumber(item?.remaining);
    const expiresAt = toIsoInstant(item?.expires_at);

    const existing = groupedPackages.get(key);
    if (!existing) {
      groupedPackages.set(key, {
        label,
        count: 1,
        used,
        total,
        remaining,
        earliestActiveResetAt: remaining > 0 ? expiresAt : null,
        earliestAnyResetAt: expiresAt,
      });
      continue;
    }

    existing.count += 1;
    existing.used += used;
    existing.total += total;
    existing.remaining += remaining;
    if (remaining > 0) {
      existing.earliestActiveResetAt = pickEarliestIso(existing.earliestActiveResetAt, expiresAt);
    }
    existing.earliestAnyResetAt = pickEarliestIso(existing.earliestAnyResetAt, expiresAt);
  }

  for (const group of groupedPackages.values()) {
    const title = group.count > 1 ? `${group.label} × ${group.count}` : group.label;
    const resetAt = group.earliestActiveResetAt || group.earliestAnyResetAt;
    quotas[title] = makeQuota(group.used, group.total, group.remaining, resetAt);
  }

  const claimedToday = checkin.claimed_today === true;
  const userObj =
    payload?.user && typeof payload.user === "object" && !Array.isArray(payload.user)
      ? (payload.user as Record<string, unknown>)
      : null;
  const raw: Record<string, unknown> = {
    userId: pickProfileString(payload?.id, payload?.user_id, payload?.userId, payload?.uid, userObj?.id, userObj?.user_id),
    email: pickProfileString(payload?.email, userObj?.email),
    username: pickProfileString(
      payload?.username,
      payload?.user_name,
      payload?.nickname,
      payload?.name,
      userObj?.username,
      userObj?.nickname,
      userObj?.name,
    ),
    lastCheckinDate: claimedToday && typeof checkin.today === "string" ? checkin.today : null,
    lastCheckinAt: claimedToday ? checkin.claimed_at ?? null : null,
    lastCheckinOk: claimedToday ? true : null,
    checkinTokens: toFiniteNumber(checkin.tokens),
    checkinStreak: toFiniteNumber(checkin.streak),
    nextMilestoneDay: toFiniteNumber(checkin.next_milestone_day),
    nextMilestoneTokens: toFiniteNumber(checkin.next_milestone_tokens),
    nextMilestoneInDays: toFiniteNumber(checkin.next_milestone_in_days),
    tokensPerUsd: toFiniteNumber(quota.tokens_per_usd),
    packages: packages.map((item: any) => ({
      id: item?.id ?? null,
      kind: item?.kind ?? null,
      totalTokens: toFiniteNumber(item?.total_tokens),
      usedTokens: toFiniteNumber(item?.used_tokens),
      remaining: toFiniteNumber(item?.remaining),
      expiresAt: toIsoInstant(item?.expires_at),
    })),
  };

  return {
    plan: SITE_LABELS[site],
    quotas,
    raw,
  };
}

interface FetchMeOutcome {
  ok: boolean;
  payload?: Record<string, any>;
  authError?: boolean;
  noteType?: "auth" | "unavailable" | "parse";
  message?: string;
}

async function fetchU1s1Me(
  session: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
  site: U1s1Site,
): Promise<FetchMeOutcome> {
  const label = SITE_LABELS[site];
  const host = SITE_HOSTS[site];
  try {
    const response = await proxyAwareFetch(
      `${host}${ME_PATH}`,
      {
        method: "GET",
        headers: {
          Accept: "*/*",
          "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
          Cookie: `${SESSION_COOKIE}=${session}`,
          Referer: `${host}/dashboard`,
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
      proxyOptions,
    );

    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        authError: true,
        noteType: "auth",
        message: `${label} dashboard session expired; re-sync from browser or paste a fresh one.`,
      };
    }
    if (!response.ok) {
      return {
        ok: false,
        noteType: "unavailable",
        message: `${label} account API error (${response.status}).`,
      };
    }

    const payload = (await response.json().catch(() => null)) as Record<string, any> | null;
    if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
      return {
        ok: false,
        noteType: "parse",
        message: `${label} account response could not be parsed.`,
      };
    }

    if (
      payload.error &&
      !payload.quota &&
      !payload.email &&
      !Array.isArray(payload.packages)
    ) {
      const errMsg =
        typeof payload.error === "string"
          ? payload.error
          : typeof payload.error?.message === "string"
            ? payload.error.message
            : "";
      const isAuth = /unauthorized|expired|session|login|token/i.test(errMsg);
      return {
        ok: false,
        ...(isAuth ? { authError: true } : {}),
        noteType: isAuth ? "auth" : "unavailable",
        message: errMsg || `${label} account API error.`,
      };
    }

    return { ok: true, payload };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      noteType: "unavailable",
      message: `${label} account API error: ${message}`,
    };
  }
}

/**
 * Verify a u1s1 dashboard session against GET /api/me and extract account identity + USD balance
 *
 * @param sessionToken raw u1s1_session cookie or Cookie header string
 * @param proxyOptions connection-level proxy settings
 * @param site which site this connection belongs to
 * @return verified account profile and balance or classified error
 */
export async function fetchU1s1Profile(
  sessionToken: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  site: U1s1Site = "cn",
): Promise<U1s1AccountProfile> {
  const label = SITE_LABELS[site];
  const session = normalizeU1s1Session(sessionToken);
  if (!session) {
    return {
      ok: false,
      authError: true,
      noteType: "credentials",
      message: `${label} dashboard session not configured.`,
      balance: 0,
    };
  }

  const me = await fetchU1s1Me(session, proxyOptions, site);
  if (!me.ok) {
    return {
      ok: false,
      authError: me.authError,
      noteType: me.noteType,
      message: me.message,
      balance: 0,
    };
  }

  const parsed = parseU1s1Me(me.payload, site);
  const raw = parsed.raw || {};
  const userId =
    pickProfileString(raw.userId, decodeJwtUserId(session)) ||
    pickProfileString(raw.email);
  const email = pickProfileString(raw.email);
  const username = pickProfileString(raw.username);
  const balance = toFiniteNumber(me.payload?.quota?.remaining_usd, 0);

  return {
    ok: true,
    userId,
    email,
    username,
    balance,
  };
}

/**
 * Read account quota and check-in state for one u1s1 connection
 *
 * @param providerSpecificData connection blob holding the dashboard session
 * @param proxyOptions connection-level proxy settings
 * @param site which site this connection belongs to
 * @return quota payload, or a message describing why it is unavailable
 */
export async function getU1s1Usage(
  providerSpecificData: Record<string, unknown> | null | undefined = null,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  site: U1s1Site = "cn",
): Promise<U1s1Usage> {
  const label = SITE_LABELS[site];
  const session = readSession(providerSpecificData);
  if (!session) {
    return {
      plan: label,
      message: `Paste the ${label} dashboard session cookie to read balance and usage packs.`,
      noteType: "credentials",
    };
  }

  const me = await fetchU1s1Me(session, proxyOptions, site);
  if (!me.ok) {
    return {
      plan: label,
      message: me.message,
      noteType: me.noteType,
    };
  }

  return parseU1s1Me(me.payload, site);
}
