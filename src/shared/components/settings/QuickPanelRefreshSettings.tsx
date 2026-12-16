// Quick panel refresh preferences rows for the shell settings modal.
//
// The rows render inside the "Menu Bar & Tray" section so the panel preference
// sits next to the tray behaviour it is often confused with. The interval row
// stays visible while auto refresh is off, because the chosen interval is what
// re-enabling restores; only the buttons are disabled.
import { Group, Row, Segmented, Switch } from "./parts";
import {
  QUICK_PANEL_REFRESH_INTERVALS,
  parseQuickPanelRefreshSettings,
  readQuickPanelRefreshSettings,
  type QuickPanelRefreshInterval,
  type QuickPanelRefreshSettings,
} from "@/panel/pages/quick-panel/refresh/refreshSettings";

/** Interval options; the labels are the bare seconds so no unit is ambiguous. */
const INTERVAL_OPTIONS = QUICK_PANEL_REFRESH_INTERVALS.map((seconds) => ({
  value: String(seconds),
  label: `${seconds} s`,
}));

export interface QuickPanelRefreshSettingsRowsProps {
  settings: QuickPanelRefreshSettings;
  /** Persist one preference through /api/settings */
  onChange: (patch: Partial<{
    quickPanelAutoRefresh: boolean;
    quickPanelRefreshInterval: QuickPanelRefreshInterval;
  }>) => void;
  /** True while the settings payload is still loading or a write is in flight */
  disabled?: boolean;
}

/**
 * Read the refresh preference form state from a /api/settings payload.
 *
 * @param payload Parsed settings response
 * @return The panel refresh preferences, defaulting to on every 30 seconds
 */
export function readQuickPanelRefreshForm(payload: unknown): QuickPanelRefreshSettings {
  return readQuickPanelRefreshSettings(payload);
}

/**
 * The two refresh preference rows of the panel.
 *
 * @param props Current preference, persistence callback and disabled flag
 * @return The refresh rows ready to be placed inside a settings Group
 */
export function QuickPanelRefreshSettingsRows({
  settings,
  onChange,
  disabled = false,
}: QuickPanelRefreshSettingsRowsProps) {
  const normalized = parseQuickPanelRefreshSettings(settings);
  return (
    <>
      <Row
        label="Automatic refresh"
        hint="Refresh the quick panel while it is visible"
      >
        <Switch
          name="quickPanelAutoRefresh"
          label="Automatic refresh"
          checked={normalized.autoRefresh}
          disabled={disabled}
          onChange={(next: boolean) => onChange({ quickPanelAutoRefresh: next })}
        />
      </Row>
      <Row
        label="Refresh interval"
        hint="How often the quick panel reloads usage, quota and routing data"
      >
        <Segmented
          options={INTERVAL_OPTIONS}
          value={String(normalized.intervalSeconds)}
          onChange={(next: string) =>
            onChange({ quickPanelRefreshInterval: Number(next) as QuickPanelRefreshInterval })
          }
          group="quick-panel-refresh"
          disabled={disabled || !normalized.autoRefresh}
        />
      </Row>
      <div className="px-4 py-3 text-[12px] leading-[1.5] text-text-muted">
        The menu bar keeps its own refresh interval
      </div>
    </>
  );
}

export default QuickPanelRefreshSettingsRows;
