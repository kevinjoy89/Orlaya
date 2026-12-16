/**
 * Shared session recovery, JWT refresh, profile probe, and key discovery helpers
 * for sub2api-based community gateways
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { toFiniteNumber } from "./shared.js";

const EXPIRY_SKEW_SECONDS = 300;
const REFRESH_TIMEOUT_MS = 8000;
const REFRESH_AUTH_REJECT_RE = /(invalid|expired|revoked|unauthorized|令牌|刷新)/i;

export interface Sub2ApiUpdatedCredentials {
  accessToken: string;
  refreshToken?: string | null;
}

export interface Sub2ApiFallbackSession {
  accessToken: string;
  refreshToken?: string | null;
  userId?: string | null;
}

export type Sub2ApiFallbackScanner = (
  expectedUserId?: string | null,
) => Promise<Sub2ApiFallbackSession | null> | Sub2ApiFallbackSession | null;

export interface Sub2ApiUsageOptions {
  fallbackScanSession?: Sub2ApiFallbackScanner;
}

export interface Sub2ApiSessionInput {
  accessToken?: string | null;
  refreshToken?: string | null;
  userId?: string | null;
}

export interface Sub2ApiSessionState {
  accessToken: string;
  refreshToken: string;
  userId: string;
}

export interface Sub2ApiBalanceData {
  id?: unknown;
  user_id?: unknown;
  userId?: unknown;
  uid?: unknown;
  email?: unknown;
  username?: unknown;
  user_name?: unknown;
  name?: unknown;
  nickname?: unknown;
  balance?: unknown;
  frozen_balance?: unknown;
  dedicated_balance?: unknown;
}

export interface Sub2ApiAccountProfile {
  ok: boolean;
  authError?: boolean;
  noteType?: "credentials" | "auth" | "unavailable" | "parse";
  message?: string;
  userId?: string | null;
  email?: string | null;
  username?: string | null;
  balance: number;
  frozenBalance: number;
  dedicatedBalance: number;
  updatedCredentials?: Sub2ApiUpdatedCredentials;
}

export interface Sub2ApiQuota {
  used: number;
  total: number;
  remaining: number;
  remainingPercentage: number;
  resetAt: string | null;
  unlimited: false;
  isCreditBalance: boolean;
  currency: string;
}

export interface Sub2ApiCheckinRaw {
  email?: string | null;
  username?: string | null;
  lastCheckinDate?: string | null;
  lastCheckinMessage?: string | null;
  lastCheckinOk?: boolean | null;
  canCheckin?: boolean | null;
  checkedInToday?: boolean | null;
  checkinDisabled?: boolean | null;
  checkinDisabledReason?: string | null;
  checkinUnavailableReason?: string | null;
  checkinStatusError?: string | null;
  [key: string]: unknown;
}

export interface Sub2ApiApiKeyItem {
  id?: unknown;
  key?: unknown;
  status?: unknown;
  name?: unknown;
  group?: {
    id?: unknown;
    name?: unknown;
    platform?: unknown;
  } | null;
}

export interface Sub2ApiSiteConfig {
  siteKey: string;
  label: string;
  origin: string;
  referer: string;
  keysReferer: string;
  meUrl: string;
  refreshUrl: string;
  apiKeysUrl: string;
  userIdPsdKey: string;
  extraHeaders?: Record<string, string>;
}

interface RefreshOutcome {
  ok: boolean;
  accessToken?: string;
  refreshToken?: string | null;
  authRejected?: boolean;
  error?: string;
}

const inFlightRefreshes = new Map<string, Promise<RefreshOutcome>>();

export function readTrimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function getLocalDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function pickProfileString(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const segment = token.split(".")[1];
    if (!segment) return null;
    const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
    const parsed = JSON.parse(Buffer.from(base64, "base64").toString("utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

export function getTokenExpiry(token: string): number | null {
  const payload = decodeJwtPayload(token);
  return typeof payload?.exp === "number" && Number.isFinite(payload.exp) ? payload.exp : null;
}

export function getTokenUserId(token: string): string {
  const payload = decodeJwtPayload(token);
  return pickProfileString(payload?.sub, payload?.user_id, payload?.userId, payload?.uid, payload?.id) || "";
}

export function isTokenExpiringSoon(token: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!token) return true;
  const exp = getTokenExpiry(token);
  if (exp === null) return false;
  return exp - nowSec <= EXPIRY_SKEW_SECONDS;
}

export function makeUsdBalanceQuota(amount: number): Sub2ApiQuota {
  const safeAmount = Math.max(0, amount);
  return {
    used: 0,
    total: safeAmount,
    remaining: safeAmount,
    remainingPercentage: safeAmount > 0 ? 100 : 0,
    resetAt: null,
    unlimited: false,
    isCreditBalance: true,
    currency: "USD",
  };
}

export function extractSub2ApiCheckinState(
  providerSpecificData: Record<string, unknown> | null | undefined,
): Sub2ApiCheckinRaw {
  return {
    lastCheckinDate:
      typeof providerSpecificData?.lastCheckinDate === "string"
        ? providerSpecificData.lastCheckinDate
        : null,
    lastCheckinMessage:
      typeof providerSpecificData?.lastCheckinMessage === "string"
        ? providerSpecificData.lastCheckinMessage
        : null,
    lastCheckinOk:
      typeof providerSpecificData?.lastCheckinOk === "boolean"
        ? providerSpecificData.lastCheckinOk
        : null,
    canCheckin: false,
    checkedInToday: null,
    checkinDisabled: null,
    checkinStatusError: null,
  };
}

export function readSub2ApiSessionFromPsd(
  site: Sub2ApiSiteConfig,
  psd: Record<string, unknown> | null | undefined,
): Sub2ApiSessionState {
  const accessToken = readTrimmed(psd?.accessToken);
  const refreshToken = readTrimmed(psd?.refreshToken);
  const userId =
    pickProfileString(psd?.[site.userIdPsdKey]) || (accessToken ? getTokenUserId(accessToken) : "");
  return { accessToken, refreshToken, userId };
}

export function normalizeSub2ApiSessionInput(
  accessTokenOrSession: string | Sub2ApiSessionInput,
): Sub2ApiSessionState {
  if (typeof accessTokenOrSession === "string") {
    const accessToken = readTrimmed(accessTokenOrSession);
    return {
      accessToken,
      refreshToken: "",
      userId: accessToken ? getTokenUserId(accessToken) : "",
    };
  }
  const accessToken = readTrimmed(accessTokenOrSession?.accessToken);
  const refreshToken = readTrimmed(accessTokenOrSession?.refreshToken);
  const userId =
    pickProfileString(accessTokenOrSession?.userId) ||
    (accessToken ? getTokenUserId(accessToken) : "");
  return { accessToken, refreshToken, userId };
}

export function buildSub2ApiBrowserHeaders(site: Sub2ApiSiteConfig): Record<string, string> {
  return {
    Accept: "application/json, text/plain, */*",
    "Accept-Language": "zh",
    Origin: site.origin,
    Referer: site.referer,
    ...(site.extraHeaders || {}),
  };
}

export function buildSub2ApiAuthHeaders(
  site: Sub2ApiSiteConfig,
  accessToken: string,
): Record<string, string> {
  return {
    ...buildSub2ApiBrowserHeaders(site),
    Authorization: `Bearer ${accessToken}`,
  };
}

async function performTokenRefresh(
  site: Sub2ApiSiteConfig,
  refreshToken: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
): Promise<RefreshOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);

  try {
    const response = await proxyAwareFetch(
      site.refreshUrl,
      {
        method: "POST",
        headers: {
          ...buildSub2ApiBrowserHeaders(site),
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ refresh_token: refreshToken }),
        signal: controller.signal,
      },
      proxyOptions,
    );

    const payload = (await response.json().catch(() => null)) as Record<string, any> | null;
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        authRejected: true,
        error:
          readTrimmed(payload?.message || payload?.error) ||
          `${site.label} refresh token invalid or expired.`,
      };
    }
    if (
      payload?.code === 401 ||
      payload?.code === 403 ||
      payload?.code === "UNAUTHORIZED"
    ) {
      return {
        ok: false,
        authRejected: true,
        error:
          readTrimmed(payload?.message || payload?.error) ||
          `${site.label} refresh token invalid or expired.`,
      };
    }
    if (!response.ok || (payload?.code !== undefined && payload?.code !== 0 && payload?.code !== "0")) {
      const msg = readTrimmed(payload?.message || payload?.error);
      return {
        ok: false,
        authRejected: REFRESH_AUTH_REJECT_RE.test(msg),
        error: msg || `${site.label} refresh error (${response.status}).`,
      };
    }

    const root =
      payload?.data && typeof payload.data === "object"
        ? (payload.data as Record<string, unknown>)
        : payload || {};
    const nextAccess = pickProfileString(root.access_token, payload?.access_token);
    if (!nextAccess) {
      return { ok: false, error: `${site.label} refresh response missing access_token.` };
    }
    const nextRefresh = pickProfileString(root.refresh_token, payload?.refresh_token) || refreshToken;

    return {
      ok: true,
      accessToken: nextAccess,
      refreshToken: nextRefresh,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message };
  } finally {
    clearTimeout(timer);
  }
}

async function singleFlightRefresh(
  site: Sub2ApiSiteConfig,
  session: Sub2ApiSessionState,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
): Promise<RefreshOutcome> {
  const tokenKey = session.userId || session.refreshToken || session.accessToken;
  const lockKey = tokenKey ? `${site.siteKey}:${tokenKey}` : "";
  const existing = lockKey ? inFlightRefreshes.get(lockKey) : undefined;
  if (existing) return existing;

  const task = performTokenRefresh(site, session.refreshToken, proxyOptions).finally(() => {
    if (lockKey && inFlightRefreshes.get(lockKey) === task) {
      inFlightRefreshes.delete(lockKey);
    }
  });
  if (lockKey) inFlightRefreshes.set(lockKey, task);
  return task;
}

async function refreshOrRecoverFromBrowser(
  site: Sub2ApiSiteConfig,
  session: Sub2ApiSessionState,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
  fallbackScanSession?: Sub2ApiFallbackScanner,
): Promise<{ ok: boolean; session: Sub2ApiSessionState; changed: boolean; error?: string }> {
  let active = { ...session };
  let changed = false;

  if (active.refreshToken) {
    const refreshed = await singleFlightRefresh(site, active, proxyOptions);
    if (refreshed.ok && refreshed.accessToken) {
      active = {
        ...active,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? active.refreshToken,
        userId: active.userId || getTokenUserId(refreshed.accessToken),
      };
      return { ok: true, session: active, changed: true };
    }
    if (!refreshed.authRejected && !fallbackScanSession) {
      return { ok: false, session: active, changed, error: refreshed.error };
    }
  }

  // Re-scan local browser storage when the user refreshed the session in a browser tab
  if (fallbackScanSession) {
    const scanned = await fallbackScanSession(active.userId || null);
    if (scanned && scanned.accessToken) {
      const scannedUserId = scanned.userId || getTokenUserId(scanned.accessToken);
      const userMatches = !active.userId || !scannedUserId || scannedUserId === active.userId;
      const hasNewerCredentials =
        scanned.accessToken !== active.accessToken ||
        (Boolean(scanned.refreshToken) && scanned.refreshToken !== active.refreshToken);

      if (userMatches && hasNewerCredentials) {
        active = {
          accessToken: scanned.accessToken,
          refreshToken: readTrimmed(scanned.refreshToken) || active.refreshToken,
          userId: active.userId || scannedUserId,
        };
        changed = true;

        if (!isTokenExpiringSoon(active.accessToken)) {
          return { ok: true, session: active, changed };
        }
        if (active.refreshToken) {
          const retried = await singleFlightRefresh(site, active, proxyOptions);
          if (retried.ok && retried.accessToken) {
            active = {
              ...active,
              accessToken: retried.accessToken,
              refreshToken: retried.refreshToken ?? active.refreshToken,
            };
            return { ok: true, session: active, changed: true };
          }
          return { ok: false, session: active, changed, error: retried.error };
        }
      }
    }
  }

  return {
    ok: false,
    session: active,
    changed,
    error: `${site.label} dashboard access token invalid or expired.`,
  };
}

function toUpdatedCredentials(
  session: Sub2ApiSessionState,
  changed: boolean,
): Sub2ApiUpdatedCredentials | undefined {
  if (!changed || !session.accessToken) return undefined;
  return {
    accessToken: session.accessToken,
    refreshToken: session.refreshToken || null,
  };
}

/**
 * Execute an authenticated sub2api action with proactive refresh, 401 retry,
 * and optional local browser fallback session recovery
 *
 * @param site target sub2api gateway configuration
 * @param initial current connection session tokens
 * @param proxyOptions proxy configuration
 * @param fallbackScanSession optional local browser session scanner
 * @param action authenticated request callback
 * @return result paired with any rotated credentials
 */
export async function runSub2ApiWithSessionRecovery<T extends { authRejected?: boolean }>(
  site: Sub2ApiSiteConfig,
  initial: Sub2ApiSessionState,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
  fallbackScanSession: Sub2ApiFallbackScanner | undefined,
  action: (session: Sub2ApiSessionState) => Promise<T>,
): Promise<{
  result: T;
  updatedCredentials?: Sub2ApiUpdatedCredentials;
  authFailed?: boolean;
  error?: string;
}> {
  let current = { ...initial };
  let changed = false;

  const canRecover = Boolean(current.refreshToken || fallbackScanSession);
  if (
    canRecover &&
    ((!current.accessToken && current.refreshToken) ||
      (current.accessToken && isTokenExpiringSoon(current.accessToken)))
  ) {
    const prep = await refreshOrRecoverFromBrowser(
      site,
      current,
      proxyOptions,
      fallbackScanSession,
    );
    if (prep.changed) {
      current = prep.session;
      changed = true;
    }
    if (!prep.ok && !current.accessToken) {
      return {
        result: { authRejected: true } as T,
        authFailed: true,
        error: prep.error,
        updatedCredentials: toUpdatedCredentials(current, changed),
      };
    }
    if (!prep.ok) {
      const exp = getTokenExpiry(current.accessToken);
      if (exp !== null && exp <= Math.floor(Date.now() / 1000)) {
        return {
          result: { authRejected: true } as T,
          authFailed: true,
          error: prep.error,
          updatedCredentials: toUpdatedCredentials(current, changed),
        };
      }
    }
  }

  let outcome = await action(current);
  if (outcome.authRejected && canRecover) {
    const recovered = await refreshOrRecoverFromBrowser(
      site,
      current,
      proxyOptions,
      fallbackScanSession,
    );
    if (recovered.changed) {
      current = recovered.session;
      changed = true;
    }
    if (!recovered.ok) {
      return {
        result: outcome,
        authFailed: true,
        error: recovered.error || `${site.label} dashboard access token invalid or expired.`,
        updatedCredentials: toUpdatedCredentials(current, changed),
      };
    }
    outcome = await action(current);
    if (outcome.authRejected) {
      return {
        result: outcome,
        authFailed: true,
        error: `${site.label} dashboard access token invalid or expired.`,
        updatedCredentials: toUpdatedCredentials(current, changed),
      };
    }
  }

  return {
    result: outcome,
    updatedCredentials: toUpdatedCredentials(current, changed),
  };
}

/**
 * Fetch the newest active API key matching an optional predicate from GET /api/v1/keys
 *
 * @param site target sub2api gateway configuration
 * @param accessToken dashboard session JWT
 * @param proxyOptions proxy configuration
 * @param matches optional extra filter for provider-specific group rules
 * @return active API key or null when no matching key exists
 */
export async function fetchSub2ApiActiveApiKey(
  site: Sub2ApiSiteConfig,
  accessToken: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  matches?: (item: Sub2ApiApiKeyItem) => boolean,
): Promise<string | null> {
  const token = typeof accessToken === "string" ? accessToken.trim() : "";
  if (!token) return null;

  try {
    const response = await proxyAwareFetch(
      site.apiKeysUrl,
      {
        method: "GET",
        headers: {
          ...buildSub2ApiAuthHeaders(site, token),
          Referer: site.keysReferer,
        },
      },
      proxyOptions,
    );
    if (!response.ok) return null;

    const payload = (await response.json().catch(() => null)) as
      | {
          code?: number | string;
          data?: { items?: Sub2ApiApiKeyItem[] };
        }
      | null;
    if (payload?.code !== 0 && payload?.code !== "0") return null;

    const items = payload?.data?.items;
    if (!Array.isArray(items)) return null;
    const active = items.find(
      (item) =>
        typeof item?.key === "string" &&
        item.key.trim() &&
        String(item.status).toLowerCase() === "active" &&
        (!matches || matches(item)),
    );
    return typeof active?.key === "string" ? active.key.trim() || null : null;
  } catch {
    return null;
  }
}

/**
 * Perform one unretried profile and USD balance request against GET /api/v1/auth/me
 *
 * @param site target sub2api gateway configuration
 * @param accessToken dashboard session JWT
 * @param proxyOptions proxy configuration
 * @return parsed account profile and balances
 */
export async function fetchSub2ApiProfileOnce(
  site: Sub2ApiSiteConfig,
  accessToken: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
): Promise<Sub2ApiAccountProfile & { authRejected?: boolean }> {
  const token = typeof accessToken === "string" ? accessToken.trim() : "";
  if (!token) {
    return {
      ok: false,
      authError: true,
      authRejected: true,
      noteType: "credentials",
      message: `${site.label} dashboard access token not configured.`,
      balance: 0,
      frozenBalance: 0,
      dedicatedBalance: 0,
    };
  }

  try {
    const meResponse = await proxyAwareFetch(
      site.meUrl,
      { method: "GET", headers: buildSub2ApiAuthHeaders(site, token) },
      proxyOptions,
    );

    if (meResponse.status === 401 || meResponse.status === 403) {
      return {
        ok: false,
        authError: true,
        authRejected: true,
        noteType: "auth",
        message: `${site.label} dashboard access token invalid or expired.`,
        balance: 0,
        frozenBalance: 0,
        dedicatedBalance: 0,
      };
    }
    if (!meResponse.ok) {
      return {
        ok: false,
        noteType: "unavailable",
        message: `${site.label} balance API error (${meResponse.status}).`,
        balance: 0,
        frozenBalance: 0,
        dedicatedBalance: 0,
      };
    }

    const payload = (await meResponse.json().catch(() => null)) as
      | { code?: number | string; message?: string; data?: Sub2ApiBalanceData }
      | null;

    if (
      payload?.code === 401 ||
      payload?.code === 403 ||
      payload?.code === "UNAUTHORIZED"
    ) {
      return {
        ok: false,
        authError: true,
        authRejected: true,
        noteType: "auth",
        message: `${site.label} dashboard access token invalid or expired.`,
        balance: 0,
        frozenBalance: 0,
        dedicatedBalance: 0,
      };
    }

    const data = payload?.data;
    if (!data || typeof data !== "object") {
      return {
        ok: false,
        noteType: "parse",
        message: `${site.label} balance response could not be parsed.`,
        balance: 0,
        frozenBalance: 0,
        dedicatedBalance: 0,
      };
    }

    return {
      ok: true,
      userId: pickProfileString(data.id, data.user_id, data.userId, data.uid),
      email: pickProfileString(data.email),
      username: pickProfileString(data.username, data.user_name, data.name, data.nickname),
      balance: toFiniteNumber(data.balance, 0),
      frozenBalance: toFiniteNumber(data.frozen_balance, 0),
      dedicatedBalance: toFiniteNumber(data.dedicated_balance, 0),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      noteType: "unavailable",
      message: `${site.label} balance error: ${message}`,
      balance: 0,
      frozenBalance: 0,
      dedicatedBalance: 0,
    };
  }
}

/**
 * Fetch the authenticated user's profile and USD balances from GET /api/v1/auth/me
 * with automatic refresh and optional browser recovery
 *
 * @param site target sub2api gateway configuration
 * @param accessTokenOrSession dashboard JWT string or session input
 * @param proxyOptions proxy configuration
 * @param fallbackScanSession optional local browser session scanner
 * @return account profile, balances, and any rotated credentials
 */
export async function fetchSub2ApiProfile(
  site: Sub2ApiSiteConfig,
  accessTokenOrSession: string | Sub2ApiSessionInput,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  fallbackScanSession?: Sub2ApiFallbackScanner,
): Promise<Sub2ApiAccountProfile> {
  const session = normalizeSub2ApiSessionInput(accessTokenOrSession);
  if (!session.accessToken && !session.refreshToken) {
    return {
      ok: false,
      authError: true,
      noteType: "credentials",
      message: `${site.label} dashboard access token not configured.`,
      balance: 0,
      frozenBalance: 0,
      dedicatedBalance: 0,
    };
  }

  const run = await runSub2ApiWithSessionRecovery(
    site,
    session,
    proxyOptions,
    fallbackScanSession,
    (active) => fetchSub2ApiProfileOnce(site, active.accessToken, proxyOptions),
  );

  if (run.authFailed && !run.result.message) {
    return {
      ok: false,
      authError: true,
      noteType: "auth",
      message: run.error || `${site.label} dashboard access token invalid or expired.`,
      balance: 0,
      frozenBalance: 0,
      dedicatedBalance: 0,
      ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
    };
  }

  const { authRejected: _ignored, ...profile } = run.result;
  return {
    ...profile,
    ...(run.updatedCredentials ? { updatedCredentials: run.updatedCredentials } : {}),
  };
}
