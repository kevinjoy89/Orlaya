// Panel refresh preferences for the quick panel window.
//
// The preference is a desktop shell setting stored in `shell-settings.json`
// next to the tray settings, because both are shell behaviour. The panel
// window cannot read the shell settings directly (its ACL only grants the
// narrow panel commands), so it receives the value through the read-only
// `quick_panel_tray_defaults` command. The menu bar keeps its own tray interval
// and is never driven by this preference. Polling stops entirely when auto
// refresh is off, but the chosen interval is still remembered so re-enabling
// restores the user's choice.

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
 * Read the refresh preferences from a gateway settings payload.
 *
 * Kept for callers that still hold a `/api/settings` document; the quick panel
 * window itself reads the shell settings answer instead.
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

/** Pages the quick panel may open on. */
export const QUICK_PANEL_DEFAULT_PAGES = ["overview", "quota", "usage", "routing"] as const;

export type QuickPanelDefaultPage = (typeof QUICK_PANEL_DEFAULT_PAGES)[number];

export interface QuickPanelPanelPreferences {
  refresh: QuickPanelRefreshSettings;
  defaultPage: QuickPanelDefaultPage;
  rememberPage: boolean;
}

/**
 * @param value Arbitrary value
 * @return Whether the value is a page the panel can open on
 */
export function isQuickPanelDefaultPage(value: unknown): value is QuickPanelDefaultPage {
  return typeof value === "string" && (QUICK_PANEL_DEFAULT_PAGES as readonly string[]).includes(value);
}

/**
 * Parse the panel preference fields of the shell's tray defaults answer.
 *
 * An older shell answers only the tray source and period, so every missing
 * field falls back on its own: a legacy shell keeps auto refresh on and polls
 * every 30 seconds instead of silently stopping.
 *
 * @param raw Answer of the read-only tray defaults command
 * @return The refresh preference plus the default page preferences
 */
export function parsePanelPreferences(raw: unknown): QuickPanelPanelPreferences {
  const data = isRecord(raw) ? raw : {};
  return {
    refresh: parseQuickPanelRefreshSettings({
      autoRefresh: data.autoRefresh,
      intervalSeconds: data.refreshInterval,
    }),
    defaultPage: isQuickPanelDefaultPage(data.defaultPage) ? data.defaultPage : "overview",
    rememberPage: data.rememberPage === true,
  };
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
