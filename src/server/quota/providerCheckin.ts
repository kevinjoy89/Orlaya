// Daily check-in scheduler for gateway providers that grant credit on check-in
//
// XingchiAPI grants a weekly allowance claimed once per day using the dashboard
// session JWT stored in providerSpecificData.accessToken

import { checkinXingchiapi } from "engine/services/usage/xingchiapi.js";
import { checkinOpenMinds } from "engine/services/usage/openminds.js";
import {
  checkinFuntoken,
  type FuntokenUpdatedCredentials,
} from "engine/services/usage/funtoken-api.js";
import {
  getProviderConnectionById,
  getProviderConnections,
  updateProviderConnection,
} from "@/lib/localDb";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import {
  createFuntokenFallbackScanner,
  createOpenMindsFallbackScanner,
  createXingchiFallbackScanner,
} from "./funtokenSessionSync";

const TICK_INTERVAL_MS = 30 * 60 * 1000;

// One scheduler and per-connection lock map per server process across duplicate imports
const g = (global.__providerCheckin ??= {
  interval: null,
  running: false,
});
const connectionLocks: Map<string, Promise<unknown>> = (global.__providerCheckinLocks ??= new Map());

const CHECKIN_PROVIDERS = ["xingchiapi", "openminds", "funtoken-api"];

/**
 * Serialize check-in read-modify-write operations for a single connection
 *
 * @param connectionId target connection identifier
 * @param task async operation to run exclusively for this connection
 * @return result of the task
 */
export async function withConnectionCheckinLock<T>(
  connectionId: string,
  task: () => Promise<T>,
): Promise<T> {
  const prev = connectionLocks.get(connectionId) ?? Promise.resolve();
  const next = prev.catch(() => undefined).then(task);
  const cleanup = next.then(
    () => undefined,
    () => undefined,
  );
  connectionLocks.set(connectionId, cleanup);
  try {
    return await next;
  } finally {
    if (connectionLocks.get(connectionId) === cleanup) {
      connectionLocks.delete(connectionId);
    }
  }
}

/** Local calendar day so "today" matches the user's own dashboard */
export function todayKey(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export interface CheckinDeps {
  getProviderConnections: typeof getProviderConnections;
  getProviderConnectionById?: typeof getProviderConnectionById;
  updateProviderConnection: typeof updateProviderConnection;
  checkin: typeof checkinXingchiapi;
  checkinOpenMinds?: typeof checkinOpenMinds;
  checkinFuntoken?: typeof checkinFuntoken;
  resolveConnectionProxyConfig: typeof resolveConnectionProxyConfig;
  now: () => Date;
}

function createDefaultDeps(): CheckinDeps {
  return {
    getProviderConnections,
    getProviderConnectionById,
    updateProviderConnection,
    checkin: checkinXingchiapi,
    checkinOpenMinds,
    checkinFuntoken,
    resolveConnectionProxyConfig,
    now: () => new Date(),
  };
}

export function readDashboardAccessToken(
  providerSpecificData: Record<string, unknown> | null | undefined,
) {
  const raw = providerSpecificData?.accessToken;
  return typeof raw === "string" ? raw.trim() : "";
}

export interface CheckinSummary {
  /** Set when a tick was skipped because the previous one is still running */
  skipped?: "busy";
  checkedIn: string[];
  alreadyDone: number;
  failed: number;
}

/**
 * Check in once for every connection that is enabled, credentialed, and not yet
 * checked in today
 *
 * @param deps injected collaborators (tests replace these)
 * @param state per-process scheduling state
 * @return summary of what this tick did
 */
export async function runCheckinTick(
  deps: CheckinDeps = createDefaultDeps(),
  state = g,
): Promise<CheckinSummary> {
  if (state.running) return { skipped: "busy", checkedIn: [], alreadyDone: 0, failed: 0 };
  state.running = true;
  const summary: CheckinSummary = { checkedIn: [], alreadyDone: 0, failed: 0 };

  try {
    const today = todayKey(deps.now());
    for (const provider of CHECKIN_PROVIDERS) {
      const connections = await deps.getProviderConnections({ provider, isActive: true });
      for (const conn of connections || []) {
        await withConnectionCheckinLock(conn.id, async () => {
          const latestBefore = deps.getProviderConnectionById
            ? (await deps.getProviderConnectionById(conn.id)) || conn
            : conn;
          if (latestBefore.isActive === false) return;

          const psd = (latestBefore.providerSpecificData || {}) as Record<string, unknown>;
          if (psd.checkinEnabled === false) return;
          const usedToken = readDashboardAccessToken(psd);
          if (!usedToken) return;
          if (psd.lastCheckinDate === today) {
            summary.alreadyDone += 1;
            return;
          }

          // A proxy failure must not be recorded as checked in; let the next tick retry
          let proxyOptions = null;
          try {
            proxyOptions = await deps.resolveConnectionProxyConfig(psd);
          } catch {
            proxyOptions = null;
          }

          const result = (
            provider === "funtoken-api" && deps.checkinFuntoken
              ? await deps.checkinFuntoken(psd, proxyOptions as any, {
                  fallbackScanSession: createFuntokenFallbackScanner(
                    typeof psd.funtokenUserId === "string" ? psd.funtokenUserId : null,
                  ),
                })
              : provider === "openminds"
                ? await (deps.checkinOpenMinds || checkinOpenMinds)(psd, proxyOptions as any, {
                    fallbackScanSession: createOpenMindsFallbackScanner(
                      typeof psd.openmindsUserId === "string" ? psd.openmindsUserId : null,
                    ),
                  })
                : await deps.checkin(psd, proxyOptions as any, {
                    fallbackScanSession: createXingchiFallbackScanner(
                      typeof psd.xingchiUserId === "string" ? psd.xingchiUserId : null,
                    ),
                  })
          ) as {
            ok: boolean;
            message: string;
            authError?: boolean;
            checkinDisabled?: boolean;
            balanceFull?: boolean;
            updatedCredentials?: FuntokenUpdatedCredentials;
          };

          const updatedCreds = result.updatedCredentials;
          // Do not lock lastCheckinDate when balance is already full so later ticks can top it up after spend
          const shouldWriteCheckinState =
            !result.checkinDisabled && !result.balanceFull && (result.ok || result.authError);

          if (!shouldWriteCheckinState && !updatedCreds?.accessToken) {
            summary.failed += 1;
            return;
          }

          // Re-read after the network round-trip so concurrent token links or edits are not clobbered
          const latestAfter = deps.getProviderConnectionById
            ? (await deps.getProviderConnectionById(conn.id)) || latestBefore
            : latestBefore;
          const freshPsd = (latestAfter.providerSpecificData || {}) as Record<string, unknown>;
          const currentToken = readDashboardAccessToken(freshPsd);

          // If the user linked a newer token while this request was in flight, do not stain it with an old authError
          if (currentToken && currentToken !== usedToken && !result.ok) {
            summary.failed += 1;
            return;
          }

          const nextPsd: Record<string, unknown> = { ...freshPsd };
          if (updatedCreds?.accessToken) {
            nextPsd.accessToken = updatedCreds.accessToken;
            if (updatedCreds.refreshToken !== undefined && updatedCreds.refreshToken !== null) {
              nextPsd.refreshToken = updatedCreds.refreshToken;
            }
            if (updatedCreds.funtokenDeviceId) {
              nextPsd.funtokenDeviceId = updatedCreds.funtokenDeviceId;
            }
          }
          if (shouldWriteCheckinState) {
            nextPsd.lastCheckinDate = today;
            nextPsd.lastCheckinAt = deps.now().toISOString();
            nextPsd.lastCheckinMessage = result.message;
            nextPsd.lastCheckinOk = result.ok;
          }

          await deps.updateProviderConnection(conn.id, { providerSpecificData: nextPsd });

          if (result.ok) summary.checkedIn.push(conn.id);
          else summary.failed += 1;
        });
      }
    }
  } catch (e) {
    console.warn("[Checkin] tick error:", e instanceof Error ? e.message : e);
  } finally {
    state.running = false;
  }
  return summary;
}

export function startProviderCheckin() {
  if (g.interval) return;
  console.log("[Checkin] scheduler started");
  runCheckinTick().catch(() => {});
  g.interval = setInterval(() => { runCheckinTick().catch(() => {}); }, TICK_INTERVAL_MS);
  if (g.interval.unref) g.interval.unref();
}

export function stopProviderCheckin() {
  if (!g.interval) return;
  clearInterval(g.interval);
  g.interval = null;
  console.log("[Checkin] scheduler stopped");
}

/** True when at least one connection may check in */
export async function hasAnyCheckinEnabled(
  getConnections: typeof getProviderConnections = getProviderConnections,
) {
  for (const provider of CHECKIN_PROVIDERS) {
    const connections = await getConnections({ provider, isActive: true });
    for (const conn of connections || []) {
      const psd = (conn.providerSpecificData || {}) as Record<string, unknown>;
      if (psd.checkinEnabled !== false && readDashboardAccessToken(psd)) return true;
    }
  }
  return false;
}
