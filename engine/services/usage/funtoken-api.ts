/**
 * FunTokenAPI (ai.quqimeng.com) — CNY-converted balance lookup, lazy token
 * rotation with browser-storage fallback recovery, and dual-channel check-in
 *
 *   POST /v1/auth/refresh
 *   GET  /v1/auth/me
 *   GET  /v1/billing/balance
 *   GET  /v1/user/balance
 *   GET  /v1/billing/checkin/status
 *   POST /v1/billing/checkin
 */

import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { toFiniteNumber } from "./shared.js";

const ME_URL = "https://ai.quqimeng.com/v1/auth/me";
const BALANCE_URL = "https://ai.quqimeng.com/v1/billing/balance";
const USER_BALANCE_URL = "https://ai.quqimeng.com/v1/user/balance";
const CHECKIN_STATUS_URL = "https://ai.quqimeng.com/v1/billing/checkin/status";
const CHECKIN_URL = "https://ai.quqimeng.com/v1/billing/checkin";
const REFRESH_URL = "https://ai.quqimeng.com/v1/auth/refresh";
const CONSOLE_CLIENT_VERSION = "console-1";
const EXPIRY_SKEW_SECONDS = 300;
const REFRESH_TIMEOUT_MS = 8000;
const ALREADY_CHECKED_IN_RE = /(already|今日|已签到|已簽到|重复)/i;
const CLIENT_CHANNEL_REJECT_RE = /(client|version|console|渠道|客户端版本)/i;

export interface FuntokenUpdatedCredentials {
  accessToken: string;
  refreshToken?: string | null;
  funtokenDeviceId?: string | null;
}

export interface FuntokenFallbackSession {
  accessToken: string;
  refreshToken?: string | null;
  deviceId?: string | null;
  userId?: string | null;
}

export type FuntokenFallbackScanner = (
  expectedUserId?: string | null,
) => Promise<FuntokenFallbackSession | null> | FuntokenFallbackSession | null;

export interface FuntokenUsageOptions {
  apiKey?: string | null;
  force?: boolean;
  fallbackScanSession?: FuntokenFallbackScanner;
}

export interface FuntokenQuota {
  used: number;
  total: number;
  remaining: number;
  remainingPercentage: number;
  resetAt: string | null;
  unlimited: false;
  isCreditBalance: boolean;
  currency: string;
}

export interface FuntokenCheckinRaw {
  lastCheckinDate?: string | null;
  lastCheckinMessage?: string | null;
  lastCheckinOk?: boolean | null;
  canCheckin?: boolean | null;
  checkedInToday?: boolean | null;
  checkinDisabled?: boolean | null;
  checkinDisabledReason?: string | null;
  checkinStatusError?: string | null;
}

export interface FuntokenUsage {
  plan?: string;
  message?: string;
  noteType?: string;
  quotas?: Record<string, FuntokenQuota>;
  raw?: FuntokenCheckinRaw;
  updatedCredentials?: FuntokenUpdatedCredentials;
}

export interface FuntokenProfileResult {
  ok: boolean;
  authError?: boolean;
  noteType?: "credentials" | "auth" | "unavailable" | "parse";
  message?: string;
  userId?: string | null;
  email?: string | null;
  username?: string | null;
  balance: number;
  frozenBalance: number;
  totalRecharged: number;
  totalConsumed: number;
  updatedCredentials?: FuntokenUpdatedCredentials;
}

export interface FuntokenCheckinResult {
  ok: boolean;
  message: string;
  authError?: boolean;
  alreadyCheckedIn?: boolean;
  checkinDisabled?: boolean;
  updatedCredentials?: FuntokenUpdatedCredentials;
}

interface SessionState {
  accessToken: string;
  refreshToken: string;
  deviceId: string;
  userId: string;
}

interface CheckinStatusOutcome {
  ok: boolean;
  canCheckin: boolean;
  checkedInToday: boolean;
  checkinDisabled?: boolean;
  checkinDisabledReason?: string | null;
  authError?: boolean;
  message?: string;
  error?: string;
  channelRejected?: boolean;
}

interface RefreshOutcome {
  ok: boolean;
  accessToken?: string;
  refreshToken?: string | null;
  deviceId?: string | null;
  authRejected?: boolean;
  error?: string;
}

const inFlightRefreshes = new Map<string, Promise<RefreshOutcome>>();

function getLocalDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function readTrimmed(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function pickString(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const segment = token.split(".")[1];
    if (!segment) return null;
    const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
    const jsonText = Buffer.from(base64, "base64").toString("utf8");
    const parsed = JSON.parse(jsonText);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function getTokenExpiry(token: string): number | null {
  const payload = decodeJwtPayload(token);
  return typeof payload?.exp === "number" && Number.isFinite(payload.exp) ? payload.exp : null;
}

function getTokenDeviceId(token: string): string {
  const payload = decodeJwtPayload(token);
  return pickString(payload?.dev, payload?.device_id, payload?.deviceId) || "";
}

function getTokenUserId(token: string): string {
  const payload = decodeJwtPayload(token);
  return pickString(payload?.sub, payload?.user_id, payload?.userId, payload?.id) || "";
}

function isTokenExpiringSoon(token: string, nowSec = Math.floor(Date.now() / 1000)): boolean {
  if (!token) return true;
  const exp = getTokenExpiry(token);
  if (exp === null) return false;
  return exp - nowSec <= EXPIRY_SKEW_SECONDS;
}

function readSessionFromPsd(
  psd: Record<string, unknown> | null | undefined,
): SessionState {
  const accessToken = readTrimmed(psd?.accessToken);
  const refreshToken = readTrimmed(psd?.refreshToken);
  const deviceId = readTrimmed(psd?.funtokenDeviceId) || (accessToken ? getTokenDeviceId(accessToken) : "");
  const userId = readTrimmed(psd?.funtokenUserId) || (accessToken ? getTokenUserId(accessToken) : "");
  return { accessToken, refreshToken, deviceId, userId };
}

function buildAuthHeaders(
  session: SessionState,
  useConsoleChannel = false,
): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "application/json",
    Authorization: `Bearer ${session.accessToken}`,
  };
  if (session.deviceId) {
    headers["X-Client-Id"] = session.deviceId;
  }
  if (useConsoleChannel) {
    headers["X-Client-Version"] = CONSOLE_CLIENT_VERSION;
  }
  return headers;
}

function makeCnyBalanceQuota(amount: number): FuntokenQuota {
  const safeAmount = Math.max(0, amount);
  return {
    used: 0,
    total: safeAmount,
    remaining: safeAmount,
    remainingPercentage: safeAmount > 0 ? 100 : 0,
    resetAt: null,
    unlimited: false,
    isCreditBalance: true,
    currency: "CNY",
  };
}

function extractCheckinState(
  psd: Record<string, unknown> | null | undefined,
): FuntokenCheckinRaw {
  return {
    lastCheckinDate: typeof psd?.lastCheckinDate === "string" ? psd.lastCheckinDate : null,
    lastCheckinMessage: typeof psd?.lastCheckinMessage === "string" ? psd.lastCheckinMessage : null,
    lastCheckinOk: typeof psd?.lastCheckinOk === "boolean" ? psd.lastCheckinOk : null,
    canCheckin: false,
    checkedInToday: null,
    checkinDisabled: null,
    checkinDisabledReason: null,
    checkinStatusError: null,
  };
}

async function performTokenRefresh(
  refreshToken: string,
  deviceId: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
): Promise<RefreshOutcome> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REFRESH_TIMEOUT_MS);

  try {
    const body: Record<string, string> = {
      refresh_token: refreshToken,
      device_name: "Orlaya",
      platform: "web",
    };
    if (deviceId) body.device_id = deviceId;

    const response = await proxyAwareFetch(
      REFRESH_URL,
      {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
          ...(deviceId ? { "X-Client-Id": deviceId } : {}),
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      },
      proxyOptions,
    );

    const payload = (await response.json().catch(() => null)) as Record<string, any> | null;
    if (response.status === 401 || response.status === 403) {
      return {
        ok: false,
        authRejected: true,
        error: readTrimmed(payload?.message || payload?.error) || "Refresh token invalid or expired.",
      };
    }
    if (!response.ok || payload?.ok === false) {
      const msg = readTrimmed(payload?.message || payload?.error);
      const authRejected = /invalid|expired|revoked|unauthorized|令牌/i.test(msg);
      return {
        ok: false,
        authRejected,
        error: msg || `FunTokenAPI refresh error (${response.status}).`,
      };
    }

    const root =
      payload?.data && typeof payload.data === "object"
        ? (payload.data as Record<string, unknown>)
        : payload || {};
    const nextAccess = pickString(root.access_token, payload?.access_token);
    if (!nextAccess) {
      return { ok: false, error: "FunTokenAPI refresh response missing access_token." };
    }
    const nextRefresh = pickString(root.refresh_token, payload?.refresh_token) || refreshToken;
    const nextDevice = deviceId || getTokenDeviceId(nextAccess);

    return {
      ok: true,
      accessToken: nextAccess,
      refreshToken: nextRefresh,
      deviceId: nextDevice || null,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: message };
  } finally {
    clearTimeout(timer);
  }
}

async function singleFlightRefresh(
  session: SessionState,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
): Promise<RefreshOutcome> {
  const lockKey = session.userId || session.refreshToken || session.accessToken;
  const existing = lockKey ? inFlightRefreshes.get(lockKey) : undefined;
  if (existing) return existing;

  const task = performTokenRefresh(session.refreshToken, session.deviceId, proxyOptions).finally(
    () => {
      if (lockKey && inFlightRefreshes.get(lockKey) === task) {
        inFlightRefreshes.delete(lockKey);
      }
    },
  );
  if (lockKey) inFlightRefreshes.set(lockKey, task);
  return task;
}

async function refreshOrRecoverFromBrowser(
  session: SessionState,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
  fallbackScanSession?: FuntokenFallbackScanner,
): Promise<{ ok: boolean; session: SessionState; changed: boolean; error?: string }> {
  let active = { ...session };
  let changed = false;

  if (active.refreshToken) {
    const refreshed = await singleFlightRefresh(active, proxyOptions);
    if (refreshed.ok && refreshed.accessToken) {
      active = {
        ...active,
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? active.refreshToken,
        deviceId: refreshed.deviceId ?? active.deviceId,
      };
      return { ok: true, session: active, changed: true };
    }
    if (!refreshed.authRejected && !fallbackScanSession) {
      return { ok: false, session: active, changed, error: refreshed.error };
    }
  }

  // Fallback: re-scan local browser storage when another tab rotated the refresh token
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
          deviceId: readTrimmed(scanned.deviceId) || active.deviceId || getTokenDeviceId(scanned.accessToken),
          userId: active.userId || scannedUserId,
        };
        changed = true;

        if (!isTokenExpiringSoon(active.accessToken)) {
          return { ok: true, session: active, changed };
        }
        if (active.refreshToken) {
          const retried = await singleFlightRefresh(active, proxyOptions);
          if (retried.ok && retried.accessToken) {
            active = {
              ...active,
              accessToken: retried.accessToken,
              refreshToken: retried.refreshToken ?? active.refreshToken,
              deviceId: retried.deviceId ?? active.deviceId,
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
    error: "FunTokenAPI dashboard access token invalid or expired.",
  };
}

async function runWithSessionRecovery<T extends { authRejected?: boolean }>(
  initial: SessionState,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
  fallbackScanSession: FuntokenFallbackScanner | undefined,
  action: (session: SessionState) => Promise<T>,
): Promise<{ result: T; updatedCredentials?: FuntokenUpdatedCredentials; authFailed?: boolean; error?: string }> {
  let current = { ...initial };
  let changed = false;

  if ((!current.accessToken && current.refreshToken) || (current.accessToken && isTokenExpiringSoon(current.accessToken) && (current.refreshToken || fallbackScanSession))) {
    const prep = await refreshOrRecoverFromBrowser(current, proxyOptions, fallbackScanSession);
    if (prep.changed) {
      current = prep.session;
      changed = true;
    }
    if (!prep.ok && !current.accessToken) {
      return {
        result: { authRejected: true } as T,
        authFailed: true,
        error: prep.error,
      };
    }
    // If access_token is still unexpired despite transient refresh error, allow the call first
    if (!prep.ok && isTokenExpiringSoon(current.accessToken, Math.floor(Date.now() / 1000) + EXPIRY_SKEW_SECONDS)) {
      const exp = getTokenExpiry(current.accessToken);
      if (exp !== null && exp <= Math.floor(Date.now() / 1000)) {
        return {
          result: { authRejected: true } as T,
          authFailed: true,
          error: prep.error,
        };
      }
    }
  }

  let outcome = await action(current);
  if (outcome.authRejected) {
    const recovered = await refreshOrRecoverFromBrowser(current, proxyOptions, fallbackScanSession);
    if (recovered.changed) {
      current = recovered.session;
      changed = true;
    }
    if (!recovered.ok) {
      return {
        result: outcome,
        authFailed: true,
        error: recovered.error || "FunTokenAPI dashboard access token invalid or expired.",
        ...(changed
          ? {
              updatedCredentials: {
                accessToken: current.accessToken,
                refreshToken: current.refreshToken || null,
                funtokenDeviceId: current.deviceId || null,
              },
            }
          : {}),
      };
    }
    outcome = await action(current);
    if (outcome.authRejected) {
      return {
        result: outcome,
        authFailed: true,
        error: "FunTokenAPI dashboard access token invalid or expired.",
      };
    }
  }

  return {
    result: outcome,
    ...(changed
      ? {
          updatedCredentials: {
            accessToken: current.accessToken,
            refreshToken: current.refreshToken || null,
            funtokenDeviceId: current.deviceId || null,
          },
        }
      : {}),
  };
}

async function fetchJsonWithChannelFallback(
  url: string,
  method: "GET" | "POST",
  session: SessionState,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
): Promise<{
  responseStatus: number;
  ok: boolean;
  authRejected?: boolean;
  payload: Record<string, any> | null;
  errorMessage?: string;
}> {
  const send = async (useConsole: boolean) => {
    const res = await proxyAwareFetch(
      url,
      {
        method,
        headers: buildAuthHeaders(session, useConsole),
        ...(method === "POST" ? { body: "{}" } : {}),
      },
      proxyOptions,
    );
    const payload = (await res.json().catch(() => null)) as Record<string, any> | null;
    return { res, payload };
  };

  // Prefer the client channel first (omits X-Client-Version) and fall back to console-1 if rejected
  let attempt = await send(false);
  if (attempt.res.status === 401) {
    return { responseStatus: 401, ok: false, authRejected: true, payload: attempt.payload };
  }

  const firstMsg = readTrimmed(attempt.payload?.message || attempt.payload?.error);
  const firstClientRejected =
    attempt.res.status === 400 ||
    attempt.res.status === 403 ||
    attempt.res.status === 404 ||
    (attempt.payload?.ok === false && CLIENT_CHANNEL_REJECT_RE.test(firstMsg));

  if (firstClientRejected && !ALREADY_CHECKED_IN_RE.test(firstMsg)) {
    const fallbackAttempt = await send(true);
    if (fallbackAttempt.res.status === 401) {
      return { responseStatus: 401, ok: false, authRejected: true, payload: fallbackAttempt.payload };
    }
    if (fallbackAttempt.res.ok || fallbackAttempt.res.status !== 403) {
      attempt = fallbackAttempt;
    }
  }

  if (attempt.res.status === 403) {
    return {
      responseStatus: 403,
      ok: false,
      authRejected: true,
      payload: attempt.payload,
      errorMessage: readTrimmed(attempt.payload?.message || attempt.payload?.error),
    };
  }

  const msg = readTrimmed(attempt.payload?.message || attempt.payload?.error);
  return {
    responseStatus: attempt.res.status,
    ok: attempt.res.ok && attempt.payload?.ok !== false,
    payload: attempt.payload,
    ...(msg ? { errorMessage: msg } : {}),
  };
}

function parseFuntokenCheckinObject(
  checkinData: Record<string, unknown> | null | undefined,
  today = getLocalDateKey(),
): CheckinStatusOutcome {
  if (!checkinData || typeof checkinData !== "object") {
    return {
      ok: false,
      canCheckin: false,
      checkedInToday: false,
      error: "Check-in status response could not be parsed.",
    };
  }

  const todayChecked =
    checkinData.today_checked === true ||
    checkinData.todayChecked === true ||
    checkinData.checked_in === true ||
    checkinData.checkedIn === true;
  if (todayChecked) {
    return {
      ok: true,
      canCheckin: false,
      checkedInToday: true,
      message: "Checked in today",
    };
  }

  const lastOn = readTrimmed(checkinData.last_checkin_on || checkinData.lastCheckinOn);
  if (lastOn === today) {
    return {
      ok: true,
      canCheckin: false,
      checkedInToday: true,
      message: "Checked in today",
    };
  }

  if (checkinData.open === false) {
    const closedReason = readTrimmed(checkinData.closed_reason);
    const closedMessage = readTrimmed(checkinData.closed_message);
    if (/client/i.test(closedReason) && CLIENT_CHANNEL_REJECT_RE.test(`${closedReason} ${closedMessage}`)) {
      return {
        ok: false,
        canCheckin: false,
        checkedInToday: false,
        channelRejected: true,
        error: closedMessage || closedReason,
      };
    }
    return {
      ok: true,
      canCheckin: false,
      checkedInToday: false,
      checkinDisabled: true,
      checkinDisabledReason: closedMessage || closedReason || "Daily check-in is currently unavailable",
    };
  }

  if (checkinData.open === true) {
    return {
      ok: true,
      canCheckin: true,
      checkedInToday: false,
    };
  }

  return {
    ok: true,
    canCheckin: false,
    checkedInToday: false,
  };
}

function mergeCheckinIntoRaw(
  raw: FuntokenCheckinRaw,
  status: CheckinStatusOutcome,
): FuntokenCheckinRaw {
  const today = getLocalDateKey();
  if (status.ok) {
    if (status.checkedInToday) {
      return {
        ...raw,
        canCheckin: false,
        checkedInToday: true,
        checkinDisabled: false,
        checkinDisabledReason: null,
        checkinStatusError: null,
        lastCheckinDate: today,
        lastCheckinOk: true,
        lastCheckinMessage: status.message || raw.lastCheckinMessage || "Checked in today",
      };
    }
    if (status.checkinDisabled) {
      return {
        ...raw,
        canCheckin: false,
        checkedInToday: false,
        checkinDisabled: true,
        checkinDisabledReason: status.checkinDisabledReason || null,
        checkinStatusError: null,
      };
    }
    if (status.canCheckin) {
      return {
        ...raw,
        canCheckin: true,
        checkedInToday: false,
        checkinDisabled: false,
        checkinDisabledReason: null,
        checkinStatusError: null,
        lastCheckinDate: null,
        lastCheckinOk: null,
        lastCheckinMessage: null,
      };
    }
    return {
      ...raw,
      canCheckin: false,
      checkedInToday: raw.lastCheckinDate === today && raw.lastCheckinOk === true,
      checkinDisabled: false,
      checkinDisabledReason: null,
      checkinStatusError: null,
    };
  }

  return {
    ...raw,
    canCheckin: false,
    checkinDisabled: false,
    checkinDisabledReason: null,
    checkinStatusError: status.error || "Failed to query check-in status",
    checkedInToday: raw.lastCheckinDate === today && raw.lastCheckinOk === true ? true : null,
  };
}

function hasFiniteNumber(value: unknown): boolean {
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value === "string" && value.trim()) return Number.isFinite(Number(value));
  return false;
}

function parseBalances(balanceData: Record<string, unknown>) {
  const rawRate = toFiniteNumber(balanceData.points_per_yuan, 1);
  const pointsPerYuan = rawRate > 0 ? rawRate : 1;
  const rawPoints = hasFiniteNumber(balanceData.points)
    ? balanceData.points
    : hasFiniteNumber(balanceData.remaining)
      ? balanceData.remaining
      : balanceData.balance;
  const computedAvailable = toFiniteNumber(rawPoints, 0) / pointsPerYuan;
  const available = hasFiniteNumber(balanceData.balance_cny)
    ? toFiniteNumber(balanceData.balance_cny, computedAvailable)
    : computedAvailable;
  const rawFrozen = hasFiniteNumber(balanceData.frozen_points)
    ? balanceData.frozen_points
    : balanceData.frozen;
  const frozen = toFiniteNumber(rawFrozen, 0) / pointsPerYuan;
  const recharged = toFiniteNumber(balanceData.total_recharged, 0) / pointsPerYuan;
  const consumed = toFiniteNumber(balanceData.total_consumed, 0) / pointsPerYuan;
  return { available, frozen, recharged, consumed };
}

function buildBalanceQuotas(balances: {
  available: number;
  frozen: number;
  recharged: number;
  consumed: number;
}): Record<string, FuntokenQuota> {
  return {
    "Available Balance": makeCnyBalanceQuota(balances.available),
    "Frozen Balance": makeCnyBalanceQuota(balances.frozen),
    "Total Recharged": makeCnyBalanceQuota(balances.recharged),
    "Total Consumed": makeCnyBalanceQuota(balances.consumed),
  };
}

function isFlatBalancePayload(payload: unknown): payload is Record<string, unknown> {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return false;
  const record = payload as Record<string, unknown>;
  if (record.error || record.ok === false) return false;
  return (
    hasFiniteNumber(record.balance_cny) ||
    hasFiniteNumber(record.points) ||
    hasFiniteNumber(record.remaining) ||
    hasFiniteNumber(record.balance)
  );
}

async function fetchPublicUserBalance(
  bearerToken: string,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2],
): Promise<{
  ok: boolean;
  noteType?: "auth" | "unavailable" | "parse";
  message?: string;
  balances?: ReturnType<typeof parseBalances>;
}> {
  const token = readTrimmed(bearerToken);
  if (!token) {
    return {
      ok: false,
      noteType: "unavailable",
      message: "FunTokenAPI balance API credential missing.",
    };
  }

  try {
    const res = await proxyAwareFetch(
      USER_BALANCE_URL,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
      },
      proxyOptions,
    );
    const payload = (await res.json().catch(() => null)) as Record<string, any> | null;

    if (res.status === 401 || res.status === 403) {
      const msg = readTrimmed(payload?.error?.message || payload?.message || payload?.error);
      return {
        ok: false,
        noteType: "auth",
        message: msg || "FunTokenAPI credential invalid or expired.",
      };
    }

    if (!res.ok) {
      const msg = readTrimmed(payload?.error?.message || payload?.message || payload?.error);
      return {
        ok: false,
        noteType: "unavailable",
        message: msg || `FunTokenAPI balance API error (${res.status}).`,
      };
    }

    // Support direct flat payload as documented, plus wrapped { data } if present
    const target = isFlatBalancePayload(payload)
      ? payload
      : isFlatBalancePayload(payload?.data)
        ? (payload!.data as Record<string, unknown>)
        : null;
    if (!target) {
      return {
        ok: false,
        noteType: "parse",
        message: "FunTokenAPI balance response could not be parsed.",
      };
    }

    return {
      ok: true,
      balances: parseBalances(target),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      noteType: "unavailable",
      message: `FunTokenAPI balance error: ${message}`,
    };
  }
}

/**
 * Verify a FunTokenAPI browser session against /v1/auth/me and /v1/billing/balance,
 * refreshing expired short-lived access tokens when refresh_token is available
 *
 * @param credentials session tokens and device id
 * @param proxyOptions proxy configuration
 * @param fallbackScanSession optional local browser recovery callback
 * @return verified account profile and CNY-converted balance
 */
export async function fetchFuntokenProfile(
  credentials: {
    accessToken: string;
    refreshToken?: string | null;
    deviceId?: string | null;
    userId?: string | null;
  },
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  fallbackScanSession?: FuntokenFallbackScanner,
): Promise<FuntokenProfileResult> {
  const initial: SessionState = {
    accessToken: readTrimmed(credentials.accessToken),
    refreshToken: readTrimmed(credentials.refreshToken),
    deviceId: readTrimmed(credentials.deviceId) || getTokenDeviceId(readTrimmed(credentials.accessToken)),
    userId: readTrimmed(credentials.userId) || getTokenUserId(readTrimmed(credentials.accessToken)),
  };

  if (!initial.accessToken && !initial.refreshToken) {
    return {
      ok: false,
      authError: true,
      noteType: "credentials",
      message: "FunTokenAPI dashboard access token not configured.",
      balance: 0,
      frozenBalance: 0,
      totalRecharged: 0,
      totalConsumed: 0,
    };
  }

  try {
    const recovered = await runWithSessionRecovery(
      initial,
      proxyOptions,
      fallbackScanSession,
      async (session) => {
        const [meCall, balanceCall] = await Promise.all([
          fetchJsonWithChannelFallback(ME_URL, "GET", session, proxyOptions),
          fetchJsonWithChannelFallback(BALANCE_URL, "GET", session, proxyOptions),
        ]);
        if (meCall.authRejected || balanceCall.authRejected) {
          return { authRejected: true, activeToken: session.accessToken, meCall, balanceCall };
        }
        return { authRejected: false, activeToken: session.accessToken, meCall, balanceCall };
      },
    );

    if (recovered.authFailed) {
      return {
        ok: false,
        authError: true,
        noteType: "auth",
        message: recovered.error || "FunTokenAPI dashboard access token invalid or expired.",
        balance: 0,
        frozenBalance: 0,
        totalRecharged: 0,
        totalConsumed: 0,
        ...(recovered.updatedCredentials ? { updatedCredentials: recovered.updatedCredentials } : {}),
      };
    }

    const { meCall, balanceCall, activeToken } = recovered.result;
    if (!meCall.ok && !balanceCall.ok) {
      const errStatus = meCall.responseStatus || balanceCall.responseStatus;
      return {
        ok: false,
        noteType: "unavailable",
        message:
          meCall.errorMessage ||
          balanceCall.errorMessage ||
          `FunTokenAPI balance API error (${errStatus}).`,
        balance: 0,
        frozenBalance: 0,
        totalRecharged: 0,
        totalConsumed: 0,
        ...(recovered.updatedCredentials ? { updatedCredentials: recovered.updatedCredentials } : {}),
      };
    }

    const userObj = (meCall.payload?.data?.user || meCall.payload?.data || {}) as Record<string, unknown>;
    const rawBalanceData = balanceCall.payload?.data;
    let parsedBalances =
      balanceCall.ok && rawBalanceData && typeof rawBalanceData === "object"
        ? parseBalances(rawBalanceData as Record<string, unknown>)
        : null;
    if (!parsedBalances && activeToken) {
      const fallbackBalance = await fetchPublicUserBalance(activeToken, proxyOptions);
      if (fallbackBalance.ok && fallbackBalance.balances) {
        parsedBalances = fallbackBalance.balances;
      }
    }
    const { available, frozen, recharged, consumed } = parsedBalances ?? parseBalances({});

    return {
      ok: true,
      userId: pickString(userObj.id, userObj.user_id, initial.userId),
      email: pickString(userObj.email),
      username: pickString(userObj.nickname, userObj.username, userObj.name),
      balance: available,
      frozenBalance: frozen,
      totalRecharged: recharged,
      totalConsumed: consumed,
      ...(recovered.updatedCredentials ? { updatedCredentials: recovered.updatedCredentials } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      noteType: "unavailable",
      message: `FunTokenAPI balance error: ${message}`,
      balance: 0,
      frozenBalance: 0,
      totalRecharged: 0,
      totalConsumed: 0,
    };
  }
}

/**
 * Fetch FunTokenAPI CNY balances (Available Balance, Frozen Balance, Total Recharged, Total Consumed)
 * and daily check-in eligibility, rotating the 2h access token transparently when needed
 *
 * @param providerSpecificData connection metadata holding accessToken and optional refreshToken
 * @param proxyOptions proxy configuration
 * @param options optional fallback scanner for rotated browser sessions
 * @return normalized usage summary
 */
export async function getFuntokenUsage(
  providerSpecificData: Record<string, unknown> | null | undefined = null,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  options: FuntokenUsageOptions = {},
): Promise<FuntokenUsage> {
  const baseRaw = extractCheckinState(providerSpecificData);
  const initial = readSessionFromPsd(providerSpecificData);
  const apiKey = readTrimmed(options.apiKey);

  if (!initial.accessToken && !initial.refreshToken) {
    if (!apiKey) {
      return {
        plan: "FunTokenAPI",
        message: "FunTokenAPI dashboard access token not configured.",
        noteType: "credentials",
        raw: baseRaw,
      };
    }
    const keyBalance = await fetchPublicUserBalance(apiKey, proxyOptions);
    if (keyBalance.ok && keyBalance.balances) {
      return {
        plan: "FunTokenAPI",
        quotas: buildBalanceQuotas(keyBalance.balances),
        noteType: "credentials",
        raw: baseRaw,
      };
    }
    return {
      plan: "FunTokenAPI",
      message: keyBalance.message || "FunTokenAPI balance API error.",
      noteType: keyBalance.noteType || "unavailable",
      raw: baseRaw,
    };
  }

  try {
    const recovered = await runWithSessionRecovery(
      initial,
      proxyOptions,
      options.fallbackScanSession,
      async (session) => {
        const balanceCall = await fetchJsonWithChannelFallback(
          BALANCE_URL,
          "GET",
          session,
          proxyOptions,
        );
        if (balanceCall.authRejected) {
          return {
            authRejected: true,
            activeToken: session.accessToken,
            balanceCall,
            statusCall: null as Awaited<ReturnType<typeof fetchJsonWithChannelFallback>> | null,
            consoleFallbackStatus: null as Awaited<ReturnType<typeof fetchJsonWithChannelFallback>> | null,
          };
        }

        const embeddedCheckin = balanceCall.payload?.data?.checkin;
        let statusCall: Awaited<ReturnType<typeof fetchJsonWithChannelFallback>> | null = null;
        if (!embeddedCheckin || typeof embeddedCheckin !== "object") {
          statusCall = await fetchJsonWithChannelFallback(
            CHECKIN_STATUS_URL,
            "GET",
            session,
            proxyOptions,
          );
          if (statusCall.authRejected) {
            return {
              authRejected: true,
              activeToken: session.accessToken,
              balanceCall,
              statusCall,
              consoleFallbackStatus: null,
            };
          }
        }

        let consoleFallbackStatus: Awaited<ReturnType<typeof fetchJsonWithChannelFallback>> | null = null;
        const parsedEmbedded = embeddedCheckin ? parseFuntokenCheckinObject(embeddedCheckin) : null;
        if (parsedEmbedded?.channelRejected) {
          const res = await proxyAwareFetch(
            CHECKIN_STATUS_URL,
            { method: "GET", headers: buildAuthHeaders(session, true) },
            proxyOptions,
          );
          const payload = (await res.json().catch(() => null)) as Record<string, any> | null;
          consoleFallbackStatus = {
            responseStatus: res.status,
            ok: res.ok && payload?.ok !== false,
            payload,
          };
        }

        return {
          authRejected: false,
          activeToken: session.accessToken,
          balanceCall,
          statusCall,
          consoleFallbackStatus,
        };
      },
    );

    if (recovered.authFailed) {
      if (apiKey) {
        const keyBalance = await fetchPublicUserBalance(apiKey, proxyOptions);
        if (keyBalance.ok && keyBalance.balances) {
          return {
            plan: "FunTokenAPI",
            quotas: buildBalanceQuotas(keyBalance.balances),
            noteType: "auth",
            raw: baseRaw,
            ...(recovered.updatedCredentials ? { updatedCredentials: recovered.updatedCredentials } : {}),
          };
        }
      }
      return {
        plan: "FunTokenAPI",
        message: recovered.error || "FunTokenAPI dashboard access token invalid or expired.",
        noteType: "auth",
        raw: baseRaw,
        ...(recovered.updatedCredentials ? { updatedCredentials: recovered.updatedCredentials } : {}),
      };
    }

    const { balanceCall, statusCall, consoleFallbackStatus, activeToken } = recovered.result;
    const balanceData = balanceCall.ok ? balanceCall.payload?.data : null;

    let resolvedBalances: ReturnType<typeof parseBalances> | null =
      balanceData && typeof balanceData === "object"
        ? parseBalances(balanceData as Record<string, unknown>)
        : null;

    if (!resolvedBalances) {
      const fallbackToken = apiKey || activeToken;
      const publicBalance = fallbackToken
        ? await fetchPublicUserBalance(fallbackToken, proxyOptions)
        : { ok: false };
      if (publicBalance.ok && publicBalance.balances) {
        resolvedBalances = publicBalance.balances;
      } else {
        if (!balanceCall.ok) {
          return {
            plan: "FunTokenAPI",
            message:
              balanceCall.errorMessage ||
              `FunTokenAPI balance API error (${balanceCall.responseStatus}).`,
            noteType: "unavailable",
            raw: baseRaw,
            ...(recovered.updatedCredentials ? { updatedCredentials: recovered.updatedCredentials } : {}),
          };
        }
        return {
          plan: "FunTokenAPI",
          message: "FunTokenAPI balance response could not be parsed.",
          noteType: "parse",
          raw: baseRaw,
          ...(recovered.updatedCredentials ? { updatedCredentials: recovered.updatedCredentials } : {}),
        };
      }
    }

    const quotas = buildBalanceQuotas(resolvedBalances);

    let checkinOutcome: CheckinStatusOutcome;
    if (consoleFallbackStatus?.ok && consoleFallbackStatus.payload?.data) {
      checkinOutcome = parseFuntokenCheckinObject(consoleFallbackStatus.payload.data);
    } else if (balanceData && typeof balanceData === "object" && (balanceData as any).checkin && typeof (balanceData as any).checkin === "object") {
      checkinOutcome = parseFuntokenCheckinObject((balanceData as any).checkin);
    } else if (statusCall) {
      checkinOutcome = statusCall.ok
        ? parseFuntokenCheckinObject(statusCall.payload?.data || statusCall.payload)
        : {
            ok: false,
            canCheckin: false,
            checkedInToday: false,
            error: statusCall.errorMessage || `FunTokenAPI check-in status API error (${statusCall.responseStatus})`,
          };
    } else {
      checkinOutcome = { ok: false, canCheckin: false, checkedInToday: false, error: "Check-in status missing." };
    }

    return {
      plan: "FunTokenAPI",
      quotas,
      raw: mergeCheckinIntoRaw(baseRaw, checkinOutcome),
      ...(recovered.updatedCredentials ? { updatedCredentials: recovered.updatedCredentials } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      plan: "FunTokenAPI",
      message: `FunTokenAPI balance error: ${message}`,
      noteType: "unavailable",
      raw: baseRaw,
    };
  }
}

/**
 * Query check-in eligibility and claim today's FunTokenAPI reward via client channel
 * first, falling back to console-1 when the client channel is rejected
 *
 * @param providerSpecificData connection metadata holding accessToken and optional refreshToken
 * @param proxyOptions proxy configuration
 * @param options optional fallback scanner for rotated browser sessions
 * @return check-in result plus any refreshed session credentials to persist
 */
export async function checkinFuntoken(
  providerSpecificData: Record<string, unknown> | null | undefined = null,
  proxyOptions: Parameters<typeof proxyAwareFetch>[2] = null,
  options: FuntokenUsageOptions = {},
): Promise<FuntokenCheckinResult> {
  const initial = readSessionFromPsd(providerSpecificData);
  if (!initial.accessToken && !initial.refreshToken) {
    return {
      ok: false,
      message: "FunTokenAPI dashboard access token not configured.",
      authError: true,
    };
  }

  try {
    const recovered = await runWithSessionRecovery(
      initial,
      proxyOptions,
      options.fallbackScanSession,
      async (session) => {
        const statusCall = await fetchJsonWithChannelFallback(
          CHECKIN_STATUS_URL,
          "GET",
          session,
          proxyOptions,
        );
        if (statusCall.authRejected) {
          return { authRejected: true, outcome: null as FuntokenCheckinResult | null };
        }
        if (!statusCall.ok) {
          return {
            authRejected: false,
            outcome: {
              ok: false,
              message:
                statusCall.errorMessage ||
                `FunTokenAPI check-in status API error (${statusCall.responseStatus})`,
            },
          };
        }

        let statusParsed = parseFuntokenCheckinObject(
          statusCall.payload?.data || statusCall.payload,
        );
        if (statusParsed.channelRejected) {
          const consoleStatusRes = await proxyAwareFetch(
            CHECKIN_STATUS_URL,
            { method: "GET", headers: buildAuthHeaders(session, true) },
            proxyOptions,
          );
          if (consoleStatusRes.status === 401 || consoleStatusRes.status === 403) {
            return { authRejected: true, outcome: null };
          }
          const consoleStatusJson = (await consoleStatusRes.json().catch(() => null)) as Record<string, any> | null;
          statusParsed = parseFuntokenCheckinObject(consoleStatusJson?.data || consoleStatusJson);
        }

        if (statusParsed.checkedInToday) {
          return {
            authRejected: false,
            outcome: {
              ok: true,
              alreadyCheckedIn: true,
              message: statusParsed.message || "Checked in today",
            },
          };
        }

        if (statusParsed.checkinDisabled) {
          return {
            authRejected: false,
            outcome: {
              ok: false,
              checkinDisabled: true,
              message: statusParsed.checkinDisabledReason || "Daily check-in is currently unavailable",
            },
          };
        }

        if (!statusParsed.ok || !statusParsed.canCheckin) {
          return {
            authRejected: false,
            outcome: {
              ok: false,
              message: statusParsed.error || "Check-in is currently unavailable",
            },
          };
        }

        const postCall = await fetchJsonWithChannelFallback(
          CHECKIN_URL,
          "POST",
          session,
          proxyOptions,
        );
        if (postCall.authRejected) {
          return { authRejected: true, outcome: null };
        }

        const msg = readTrimmed(
          postCall.payload?.message || postCall.payload?.error || postCall.errorMessage,
        );
        if (ALREADY_CHECKED_IN_RE.test(msg)) {
          return {
            authRejected: false,
            outcome: {
              ok: true,
              alreadyCheckedIn: true,
              message: msg || "Checked in today",
            },
          };
        }

        if (!postCall.ok) {
          return {
            authRejected: false,
            outcome: {
              ok: false,
              message: msg || `FunTokenAPI check-in API error (${postCall.responseStatus})`,
            },
          };
        }

        return {
          authRejected: false,
          outcome: {
            ok: true,
            message: msg || "Checked in today",
          },
        };
      },
    );

    if (recovered.authFailed || !recovered.result.outcome) {
      return {
        ok: false,
        authError: true,
        message: recovered.error || "FunTokenAPI dashboard access token invalid or expired.",
        ...(recovered.updatedCredentials ? { updatedCredentials: recovered.updatedCredentials } : {}),
      };
    }

    return {
      ...recovered.result.outcome,
      ...(recovered.updatedCredentials ? { updatedCredentials: recovered.updatedCredentials } : {}),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      message: `FunTokenAPI check-in error: ${message}`,
    };
  }
}
