// Shared refresh preferences contract for the quick panel.
//
// The gateway settings route validates against these values and the quick
// panel window reads them back, so the allow-list lives here instead of being
// duplicated on both sides. The quick panel interval is independent from the
// desktop shell's tray refresh interval: the menu bar keeps its own 30s/1min/
// 5min setting and is never driven by the panel preference.

/** Supported quick panel visible refresh intervals in seconds. */
export const QUICK_PANEL_REFRESH_INTERVALS = [15, 30, 60] as const;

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
