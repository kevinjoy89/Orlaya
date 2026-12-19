// Quick panel refresh preference rows for the shell settings modal.
//
// The rows render inside the "Menu Bar & Tray" section, next to the tray
// behaviour they are often confused with. The preference is a desktop shell
// setting stored in `shell-settings.json`, so the rows read the shell snapshot
// and write through the shell bridge exactly like the tray rows do. The
// tray keeps polling independently of the panel's auto refresh switch
import { Group, Row, Segmented, Switch } from "./parts";
import {
  QUICK_PANEL_REFRESH_INTERVALS,
  parseQuickPanelRefreshSettings,
  readQuickPanelRefreshSettings,
  type QuickPanelRefreshSettings,
} from "@/panel/pages/quick-panel/refresh/refreshSettings";

/** Shell settings snapshot fields this block reads. */
export interface QuickPanelRefreshShell {
  quickPanelAutoRefresh?: boolean;
  /** Shared shell interval: 15s / 30s / 1min / 5min */
  trayUsageInterval?: string;
}

export interface QuickPanelRefreshSettingsRowsProps {
  /** Shell settings snapshot (undefined outside the desktop shell) */
  shell?: QuickPanelRefreshShell;
  /** Shell settings writer; receives the key and its new value */
  onSettingChange?: (key: string, value: unknown) => void | Promise<void>;
  /** Wraps the rows in their own card group; the tray section embeds them in one */
  grouped?: boolean;
}

// The shell stores whole minutes with a min suffix even for legacy seconds input
const INTERVAL_OPTIONS = QUICK_PANEL_REFRESH_INTERVALS.map((seconds) => ({
  seconds,
  value: seconds >= 60 ? `${seconds / 60}min` : `${seconds}s`,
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
    intervalSeconds: shell.trayUsageInterval,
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
      <Row label="Refresh interval" hint="Shared tray and quick panel refresh interval">
        <Segmented
          options={INTERVAL_OPTIONS}
          value={INTERVAL_OPTIONS.find(({ seconds }) => seconds === normalized.intervalSeconds)?.value}
          onChange={(next: string) => onSettingChange("trayUsageInterval", next)}
          group="quick-panel-refresh-interval"
        />
      </Row>
    </>
  );
  return grouped ? <Group>{rows}</Group> : rows;
}

export default QuickPanelRefreshSettingsRows;
