// Shared refresh preferences contract for the quick panel.
//
// Both the desktop shell (which owns the settings file) and the quick panel
// window (which reads them back through its narrow defaults command) parse these
// values, so the allow-list lives here instead of being duplicated on both sides.
// The quick panel interval is independent from the shell's tray refresh interval:
// the menu bar keeps its own 30s/1min/5min setting and is never driven by the
// panel preference.

/** Supported quick panel visible refresh intervals in seconds. */
export const QUICK_PANEL_REFRESH_INTERVALS = [15, 30, 60, 300] as const;

export type QuickPanelRefreshInterval = (typeof QUICK_PANEL_REFRESH_INTERVALS)[number];

/** Auto refresh defaults to on every 30 seconds. */
export const DEFAULT_QUICK_PANEL_AUTO_REFRESH = true;
export const DEFAULT_QUICK_PANEL_REFRESH_INTERVAL: QuickPanelRefreshInterval = 30;

/**
 * @param value Arbitrary value
 * @return Whether the value is one of the supported refresh intervals
 */
export function isQuickPanelRefreshInterval(
  value: unknown,
): value is QuickPanelRefreshInterval {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    (QUICK_PANEL_REFRESH_INTERVALS as readonly number[]).includes(value)
  );
}

/**
 * Normalize a stored interval, accepting both the numeric gateway value and the
 * string form the desktop shell settings file uses.
 *
 * @param value Stored interval in either representation
 * @return The supported interval, or null when the value is not usable
 */
export function normalizeQuickPanelRefreshInterval(
  value: unknown,
): QuickPanelRefreshInterval | null {
  if (isQuickPanelRefreshInterval(value)) return value;
  if (typeof value === "string") {
    // The desktop shell stores the interval with a unit suffix ("15s"), while
    // the gateway settings row stores the bare number
    const normalized = value.trim().toLowerCase();
    const parsed = normalized.endsWith("min")
      ? Number(normalized.slice(0, -3)) * 60
      : Number(normalized.replace(/s$/, ""));
    if (isQuickPanelRefreshInterval(parsed)) return parsed;
  }
  return null;
}
