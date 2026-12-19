// Menu bar and tray settings section.
//
// The tray controls that used to live inside "Usage" moved here together with
// the quick panel preferences: left click action, landing page, remember last
// page, auto refresh and its interval. Every key mirrors the serde name in the
// shell's `ShellSettings` and copies its value whitelist, because the frontend
// does not validate twice: the shell's normalize step falls back to defaults.
//
// The menu bar metric and the system notifications extend this section too,
// each as its own group, so every tray switch stays in one place.
import {
  Group,
  Row,
  SectionBody,
  SectionHeader,
  Segmented,
  Switch,
} from "./parts";
import { QuickPanelRefreshSettingsRows } from "./QuickPanelRefreshSettings";
import { QUICK_PANEL_REFRESH_SETTINGS_EVENT } from "@/panel/pages/quick-panel/useQuickPanelRefresh";

/** Fields of the shell settings snapshot this section reads */
export interface TraySettingsShell {
  trayLeftClickAction?: string;
  /** Menu bar metric: icon/tokens/cost/requests/lowestQuota, macOS only */
  trayMetric?: string;
  trayUsageEnabled?: boolean;
  trayUsagePeriod?: string;
  trayUsageInterval?: string;
  trayUsageSource?: string;
  quickPanelDefaultPage?: string;
  quickPanelRememberPage?: boolean;
  quickPanelAutoRefresh?: boolean;
  quickPanelRefreshInterval?: string;
  /** Running platform from the payload, not persisted: macos / windows / linux */
  platform?: string;
  /** Local session collection switch; the tray numbers stay zero while it is off */
  agentUsageEnabled?: boolean;
}

export interface TraySettingsProps {
  /** Shell settings snapshot, undefined outside the shell */
  shell?: TraySettingsShell;
  /** Callback that writes a shell setting back */
  onSettingChange?: (key: string, value: unknown) => void | Promise<void>;
  /** Opens watched quota management in the main window; the entry is inert when absent */
  onManageQuota?: () => void;
}

/**
 * Groups this section implements today, in render order.
 *
 * Keeping them in one constant lets the tests assert that tray settings only
 * grow in this file and that new groups are appended rather than spliced in
 * between existing ones.
 */
export const TRAY_GROUPS = [
  "leftClick",
  "metrics",
  "trayUsage",
  "quickPanel",
] as const;

/**
 * Placeholder for groups that later work still has to add, in final order.
 *
 * Empty today: every group listed in `TRAY_GROUPS` renders real controls. The
 * list stays as the documented seam for a segment whose shell capability does
 * not exist yet, where a fake switch would make users believe the setting
 * already takes effect.
 */
export const TRAY_RESERVED_GROUPS: readonly string[] = [];

// Left click actions, mirroring TRAY_LEFT_CLICK_ACTIONS in the shell
const LEFT_CLICK_OPTIONS = [
  { value: "quickPanel", label: "Show quick panel" },
  { value: "mainWindow", label: "Open main window" },
];

// Menu bar metrics, mirroring TRAY_METRICS in the shell. Both the values and
// their order are part of the contract: the first entry is icon only and is the
// fallback for an older configuration.
export const TRAY_METRIC_OPTIONS = [
  { value: "icon", label: "Icon only" },
  { value: "tokens", label: "Total tokens" },
  { value: "cost", label: "Reference cost" },
  { value: "requests", label: "Requests" },
  { value: "lowestQuota", label: "Lowest remaining quota" },
];

// Tray usage periods, mirroring TRAY_USAGE_PERIODS in the shell
const TRAY_PERIOD_OPTIONS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
  { value: "all", label: "All" },
];

// Tray data sources, mirroring TRAY_USAGE_SOURCES in the shell
const TRAY_SOURCE_OPTIONS = [
  { value: "gateway", label: "Orlaya" },
  { value: "local", label: "Local Sessions" },
];

// Quick panel landing pages, mirroring QUICK_PANEL_DEFAULT_PAGES in the shell
const DEFAULT_PAGE_OPTIONS = [
  { value: "overview", label: "Overview" },
  { value: "quota", label: "Quota" },
  { value: "usage", label: "Usage" },
  { value: "routing", label: "Routing" },
];

/**
 * Menu bar and tray settings section
 *
 * @param {TraySettingsProps} props component props
 * @returns {JSX.Element} tray behaviour and quick panel preference controls
 * @author wei
 * @since 2026-12-17
 */
export default function TraySettings({
  shell,
  onSettingChange,
  onManageQuota,
}: TraySettingsProps) {
  // A saved panel preference must reach an already open quick panel window,
  // which cannot read the shell settings itself; it re-reads on this event
  const changeSetting = (key: string, value: unknown) => {
    const result = onSettingChange?.(key, value);
    if (key.startsWith("quickPanel")) {
      void Promise.resolve(result)
        .catch(() => {})
        .then(() => {
          if (typeof window !== "undefined") {
            window.dispatchEvent(new Event(QUICK_PANEL_REFRESH_SETTINGS_EVENT));
          }
        });
    }
    return result;
  };
  // Tray settings only exist inside the shell; the section table hides this
  // segment when the window bridge is absent
  const trayAvailable = Boolean(shell && onSettingChange);
  // Tray numbers are macOS only. A payload without `platform` renders as
  // available so the frontend never disables a control before the shell does
  const trayUnsupported = Boolean(shell?.platform && shell.platform !== "macos");
  // An unusable value falls back to the default source, matching the shell's
  // normalize whitelist
  const traySource = shell?.trayUsageSource === "local" ? "local" : "gateway";
  // Left click action and landing page fall back too, so no segmented control
  // ever renders without a selected option
  const leftClick = shell?.trayLeftClickAction === "mainWindow" ? "mainWindow" : "quickPanel";
  // Menu bar metric: when the value is missing or unusable, the legacy switch
  // decides. A truthy switch means tokens were shown before the upgrade, so an
  // upgrade never changes what the user currently sees
  const metric = TRAY_METRIC_OPTIONS.some((o) => o.value === shell?.trayMetric)
    ? (shell?.trayMetric as string)
    : shell?.trayUsageEnabled === true
      ? "tokens"
      : "icon";
  const defaultPage = DEFAULT_PAGE_OPTIONS.some((o) => o.value === shell?.quickPanelDefaultPage)
    ? (shell?.quickPanelDefaultPage as string)
    : "overview";



  if (!trayAvailable) return null;

  return (
    <>
      <SectionHeader
        title="Tray & Quick Panel"
        description="Tray behavior and quick panel preferences"
      />
      <SectionBody>
        {/* Left click behaviour: what a left click on the tray icon does */}
        <Group>
          <Row
            label="Left-click action"
            hint="What a left click on the tray icon does"
          >
            <Segmented
              options={LEFT_CLICK_OPTIONS}
              value={leftClick}
              onChange={(v: string) => onSettingChange?.("trayLeftClickAction", v)}
              group="tray-left-click"
            />
          </Row>
        </Group>

        {/* Menu bar metric: the whole group is macOS only. Other platforms hide it
            rather than disabling it, because a metric that can never render is noise */}

        {trayUnsupported ? null : (
          <Group>
            <Row
              label="Menu bar metric"
              hint="What the menu bar shows next to the icon"
            >
              <Segmented
                options={TRAY_METRIC_OPTIONS}
                value={metric}
                onChange={(v: string) => onSettingChange?.("trayMetric", v)}
                group="tray-metric"
              />
            </Row>
            {/* Lowest remaining quota depends on the watch scope, so its entry sits in the same group */}
            <div className="px-4 py-3">
              <button
                type="button"
                data-settings-action="manage-quota"
                onClick={() => onManageQuota?.()}
                className="text-[12px] font-medium text-primary hover:underline"
              >
                Manage watched quotas ›
              </button>
            </div>
          </Group>
        )}

        {/* Shared tray and menu bar data settings */}
        {metric !== "icon" ? (
          <Group>
            <Row label="Tray data source" hint="Which source the tray number shows">
              <Segmented options={TRAY_SOURCE_OPTIONS} value={traySource} onChange={(v: string) => onSettingChange?.("trayUsageSource", v)} group="tray-source" />
            </Row>
            <Row label="Display period" hint="Usage window to display">
              <Segmented options={TRAY_PERIOD_OPTIONS} value={shell?.trayUsagePeriod || "day"} onChange={(v: string) => onSettingChange?.("trayUsagePeriod", v)} group="tray-period" />
            </Row>
            <Row label="Refresh interval" hint="Shared menu bar and quick panel interval">
              <Segmented
                options={[{ value: "15s", label: "15 s" }, { value: "30s", label: "30 s" }, { value: "1min", label: "1 min" }, { value: "5min", label: "5 min" }]}
                value={shell?.trayUsageInterval || shell?.quickPanelRefreshInterval || "30s"}
                onChange={(v: string) => { onSettingChange?.("trayUsageInterval", v); onSettingChange?.("quickPanelRefreshInterval", v); }}
                group="tray-interval"
              />
            </Row>
          </Group>
        ) : null}

        {/* Quick panel preferences: landing page and auto refresh */}
        <Group>
          <Row
            label="Quick panel default page"
            hint="Which page the panel opens on"
          >
            <Segmented
              options={DEFAULT_PAGE_OPTIONS}
              value={defaultPage}
              onChange={(v: string) => changeSetting("quickPanelDefaultPage", v)}
              group="quick-panel-default-page"
            />
          </Row>
          <Row
            label="Remember last page"
            hint="Reopen on the page you last viewed instead of the default"
          >
            <Switch
              name="quickPanelRememberPage"
              label="Remember last page"
              checked={shell?.quickPanelRememberPage === true}
              onChange={(v: boolean) => changeSetting("quickPanelRememberPage", v)}
            />
          </Row>
          {/* The auto refresh switch and the interval row live in the shared
              block so the quick panel work owns one copy of those controls;
              they stay inside this group to keep one "quick panel" card. */}
          <QuickPanelRefreshSettingsRows
            shell={shell}
            onSettingChange={changeSetting}
          />
        </Group>

      </SectionBody>
    </>
  );
}
