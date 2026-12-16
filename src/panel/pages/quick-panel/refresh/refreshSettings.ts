// Panel refresh preferences shared by the gateway settings route and the
// quick panel refresh controller.
//
// The quick panel refresh settings are panel preferences, not tray settings:
// they live next to the other quick panel preferences in the gateway settings
// row, while the macOS menu bar keeps its own independent tray interval.
// Polling stops entirely when auto refresh is off, but the chosen interval is
// still remembered so re-enabling restores the user's choice.

import {
  DEFAULT_QUICK_PANEL_AUTO_REFRESH,
  DEFAULT_QUICK_PANEL_REFRESH_INTERVAL,
  QUICK_PANEL_REFRESH_INTERVALS as SHARED_INTERVALS,
  isQuickPanelRefreshInterval,
  normalizeQuickPanelRefreshInterval,
  type QuickPanelRefreshInterval,
} from "@/shared/quickPanel/refresh";

export type { QuickPanelRefreshInterval };

export interface QuickPanelRefreshSettings {
  /** Whether the panel polls the gateway while it is visible */
  autoRefresh: boolean;
  /** Visible refresh interval in seconds */
  intervalSeconds: QuickPanelRefreshInterval;
}

export const QUICK_PANEL_REFRESH_INTERVALS: QuickPanelRefreshInterval[] = [
  ...SHARED_INTERVALS,
];

export const DEFAULT_QUICK_PANEL_REFRESH: QuickPanelRefreshSettings = {
  autoRefresh: DEFAULT_QUICK_PANEL_AUTO_REFRESH,
  intervalSeconds: DEFAULT_QUICK_PANEL_REFRESH_INTERVAL,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export { isQuickPanelRefreshInterval, normalizeQuickPanelRefreshInterval };

/**
 * Normalize one stored preference pair.
 *
 * Only an explicit boolean false disables auto refresh, and an unsupported
 * interval falls back to 30 seconds on its own so a corrupt interval never
 * forces polling off.
 *
 * @param raw Preference payload with camelCase keys
 * @return A complete, valid preference pair
 */
export function parseQuickPanelRefreshSettings(raw: unknown): QuickPanelRefreshSettings {
  const data = isRecord(raw) ? raw : {};
  return {
    autoRefresh: data.autoRefresh !== false,
    // Both representations are accepted so a value written by either the
    // gateway settings row or the desktop shell settings file stays valid
    intervalSeconds:
      normalizeQuickPanelRefreshInterval(data.intervalSeconds) ??
      DEFAULT_QUICK_PANEL_REFRESH.intervalSeconds,
  };
}

/**
 * Merge a partial preference over the defaults.
 *
 * @param raw Partial preference with camelCase keys
 * @return A complete, valid preference pair
 */
export function resolveQuickPanelRefreshSettings(
  raw: unknown,
): QuickPanelRefreshSettings {
  return parseQuickPanelRefreshSettings(raw);
}

/**
 * Read the refresh preferences from a /api/settings payload.
 *
 * @param payload Parsed settings response; anything unusable yields defaults
 * @return A complete, valid preference pair
 */
export function readQuickPanelRefreshSettings(payload: unknown): QuickPanelRefreshSettings {
  const data = isRecord(payload) ? payload : {};
  return parseQuickPanelRefreshSettings({
    autoRefresh: data.quickPanelAutoRefresh,
    intervalSeconds: data.quickPanelRefreshInterval,
  });
}

/**
 * @param settings The active refresh preferences
 * @return Polling interval in milliseconds, or null when auto refresh is off
 */
export function quickPanelRefreshIntervalMs(
  settings: QuickPanelRefreshSettings,
): number | null {
  return settings.autoRefresh ? settings.intervalSeconds * 1000 : null;
}

/**
 * @param seconds A supported interval
 * @return The interval in milliseconds
 */
export function refreshIntervalMs(seconds: QuickPanelRefreshInterval): number {
  return seconds * 1000;
}
