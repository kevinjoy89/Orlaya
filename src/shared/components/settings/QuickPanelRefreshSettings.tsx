// Quick panel refresh preference rows for the shell settings modal.
//
// The rows render inside the "Menu Bar & Tray" section, next to the tray
// behaviour they are often confused with. The preference is a desktop shell
// setting stored in `shell-settings.json`, so the rows read the shell snapshot
// and write through the shell bridge exactly like the tray rows do. The
// interval row stays visible while auto refresh is off because the chosen
// interval is what re-enabling restores; only its buttons are disabled.
import { Group, Row, Segmented, Switch } from "./parts";
import {
  QUICK_PANEL_REFRESH_INTERVALS,
  normalizeQuickPanelRefreshInterval,
  parseQuickPanelRefreshSettings,
  readQuickPanelRefreshSettings,
  type QuickPanelRefreshInterval,
  type QuickPanelRefreshSettings,
} from "@/panel/pages/quick-panel/refresh/refreshSettings";

/** Shell settings snapshot fields this block reads. */
export interface QuickPanelRefreshShell {
  quickPanelAutoRefresh?: boolean;
  /** Shared shell interval: 15s / 30s / 1min / 5min */
  quickPanelRefreshInterval?: string;
}

export interface QuickPanelRefreshSettingsRowsProps {
  /** Shell settings snapshot (undefined outside the desktop shell) */
  shell?: QuickPanelRefreshShell;
  /** Shell settings writer; receives the key and its new value */
  onSettingChange?: (key: string, value: unknown) => void | Promise<void>;
  /** Wraps the rows in their own card group; the tray section embeds them in one */
  grouped?: boolean;
}

/**
 * Interval options.
 *
 * The value is the shell representation ("15s"), so the segmented control and
 * the shell settings file speak the same vocabulary; the label adds a space for
 * readability.
 */
const INTERVAL_OPTIONS = QUICK_PANEL_REFRESH_INTERVALS.map((seconds) => ({
  value: `${seconds}s`,
  label: seconds >= 60 ? `${seconds / 60} min` : `${seconds} s`,
}));

/**
 * Read the refresh preference form state from a shell settings snapshot.
 *
 * @param shell Shell settings snapshot, if the desktop bridge is available
 * @return The panel refresh preferences, defaulting to on every 30 seconds
 */
export function readQuickPanelRefreshForm(shell: unknown): QuickPanelRefreshSettings {
  return readQuickPanelRefreshSettings(shell);
}

/**
 * The refresh preference rows of the panel.
 *
 * @param props Shell snapshot, shell settings writer and optional card wrapper
 * @return The refresh rows, or null outside the desktop shell
 */
export function QuickPanelRefreshSettingsRows({
  shell,
  onSettingChange,
  grouped = false,
}: QuickPanelRefreshSettingsRowsProps) {
  // Shell-only, like the tray rows: the browser form has no settings file
  if (!shell || !onSettingChange) return null;
  const normalized = parseQuickPanelRefreshSettings({
    autoRefresh: shell.quickPanelAutoRefresh,
    intervalSeconds: shell.quickPanelRefreshInterval,
  });
  const rows = (
    <>
      <Row label="Auto refresh" hint="Refresh the panel while it stays open">
        <Switch
          name="quickPanelAutoRefresh"
          label="Auto refresh"
          checked={normalized.autoRefresh}
          onChange={(next: boolean) => onSettingChange("quickPanelAutoRefresh", next)}
        />
      </Row>
      <Row label="Auto refresh interval" hint="How often the panel refreshes">
        <Segmented
          options={INTERVAL_OPTIONS}
          value={`${normalized.intervalSeconds}s`}
          onChange={(next: string) => {
            const seconds = normalizeQuickPanelRefreshInterval(next);
            if (seconds === null) return;
            // The shell stores the interval with its unit suffix
            onSettingChange("quickPanelRefreshInterval", `${seconds}s`);
          }}
          group="quick-panel-refresh-interval"
          disabled={!normalized.autoRefresh}
        />
      </Row>
      <div className="px-4 py-3 text-[12px] leading-[1.5] text-text-muted">
        The menu bar keeps its own refresh interval
      </div>
    </>
  );
  return grouped ? <Group>{rows}</Group> : rows;
}

export default QuickPanelRefreshSettingsRows;
