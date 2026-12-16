// Session and connectivity state for the quick panel.
//
// The panel only talks to the gateway origin it was loaded from. It never
// stores credentials; the dashboard session cookie is sent automatically by
// the webview. Anything other than a confirmed session marks the panel as
// locked or offline, and both states drop any cached panel data.

import {
  CACHE_IDENTITY_LOCKED,
  cacheIdentityFromAuthStatus,
} from "./refresh/cache";

export type QuickPanelStatus = "loading" | "ready" | "offline" | "locked";
export type QuickPanelProbeStatus = Exclude<QuickPanelStatus, "loading">;

export interface QuickPanelProbeResult {
  status: QuickPanelProbeStatus;
  /**
   * Cache identity of the account the answer belongs to. Only a successful
   * probe can name the account; a failed probe reports the locked identity so
   * no cached data of an unknown account is reused.
   */
  identity: string;
}

export interface QuickPanelSessionState<TData = unknown> {
  status: QuickPanelStatus;
  data: TData | null;
}

/** While the panel is visible, re-check the session on this interval. */
export const QUICK_PANEL_REFRESH_MS = 30000;

const AUTH_STATUS_PATH = "/api/auth/status";

/**
 * Classify the gateway's /api/auth/status payload.
 *
 * @param payload Parsed JSON answer from the gateway
 * @return "ready" when the session is valid or login is disabled, otherwise "locked"
 */
export function classifyAuthStatus(payload: unknown): "ready" | "locked" {
  const data = (payload ?? {}) as { authenticated?: unknown; requireLogin?: unknown };
  if (data.authenticated === true || data.requireLogin === false) return "ready";
  return "locked";
}

/**
 * Probe the same-origin gateway for connectivity and session validity.
 *
 * @param fetchImpl HTTP implementation, injectable for tests
 * @param signal Optional abort signal for a superseded probe
 * @return The resolved status; network and parse failures are reported as offline
 */
export async function probeQuickPanel(
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<QuickPanelProbeResult> {
  try {
    const response = await fetchImpl(AUTH_STATUS_PATH, {
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
      signal,
    });
    if (!response.ok) return { status: "offline", identity: CACHE_IDENTITY_LOCKED };
    const payload = await response.json();
    const status = classifyAuthStatus(payload);
    return { status, identity: cacheIdentityFromAuthStatus(payload) };
  } catch {
    return { status: "offline", identity: CACHE_IDENTITY_LOCKED };
  }
}

/**
 * Fold a fresh probe into the current panel state, dropping data on any
 * non-ready outcome so a locked or offline panel never shows stale values.
 *
 * @param state The previous panel state
 * @param probe The latest probe result
 * @param freshData Optional data to adopt when the probe is ready
 * @return The next panel state
 */
export function reduceQuickPanelState<TData>(
  state: QuickPanelSessionState<TData>,
  probe: QuickPanelProbeResult,
  freshData?: TData,
): QuickPanelSessionState<TData> {
  if (probe.status === "ready") {
    return { status: "ready", data: freshData === undefined ? state.data : freshData };
  }
  return { status: probe.status, data: null };
}

/**
 * How long to wait before the next visible refresh; null while hidden so the
 * panel never polls in the background.
 *
 * @param visible Whether the quick panel window is currently visible
 * @param intervalMs Refresh interval for a visible panel
 * @return Delay in milliseconds, or null when polling should stop
 */
export function nextRefreshDelay(
  visible: boolean,
  intervalMs: number = QUICK_PANEL_REFRESH_MS,
): number | null {
  return visible ? intervalMs : null;
}

/** URL fragment carrying the non-sensitive state marker for diagnostics. */
export function stateHash(status: QuickPanelProbeStatus): string {
  return `#state=${status}`;
}

interface ReportWindow {
  history: { replaceState: (data: unknown, unused: string, url?: string | URL | null) => void; state: unknown };
  location: { pathname: string; search: string };
}

/**
 * Publish the panel's coarse state in the URL fragment so the desktop shell can
 * observe offline / signed-out transitions without receiving any panel data.
 *
 * @param status The status to publish
 * @param win Injectable window-like object for tests
 */
export function reportQuickPanelState(
  status: QuickPanelProbeStatus,
  win: ReportWindow = window as unknown as ReportWindow,
): void {
  try {
    win.history.replaceState(win.history.state, "", `${win.location.pathname}${win.location.search}${stateHash(status)}`);
  } catch {
    // URL updates are diagnostic only; a blocked history call must not break the panel
  }
}
