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
  Notice,
  Row,
  SectionBody,
  SectionHeader,
  Segmented,
  Switch,
} from "./parts";
import { QuickPanelRefreshSettingsRows } from "./QuickPanelRefreshSettings";
import { QuickPanelNotifySettings, type NotifyPermissionState } from "./QuickPanelNotifySettings";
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
  /** Canonical global shortcut chord such as `Ctrl+Shift+O`; empty means unbound */
  quickPanelShortcut?: string;
  /** Running platform from the payload, not persisted: macos / windows / linux */
  platform?: string;
  /** Local session collection switch; the tray numbers stay zero while it is off */
  agentUsageEnabled?: boolean;
  /** System notification switch, off by default and only raised on an escalation */
  quickPanelNotifications?: boolean;
  /** Live OS notification permission: granted / denied / unknown (payload field) */
  notifyPermission?: string;
}

/** Error returned after the shell rejects a binding: code selects the copy, message aids diagnosis */
export interface ShortcutErrorInfo {
  code: string;
  message?: string;
}

export interface TraySettingsProps {
  /** Shell settings snapshot, undefined outside the shell */
  shell?: TraySettingsShell;
  /** Callback that writes a shell setting back */
  onSettingChange?: (key: string, value: unknown) => void | Promise<void>;
  /** Last failed shortcut write, passed in by the host after setSetting throws */
  shortcutError?: ShortcutErrorInfo | null;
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
  "notifications",
  "shortcuts",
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

// `key` values produced while only a modifier is held. They do not form a
// chord, so recording must not turn "the user pressed Ctrl" into a binding.
const MODIFIER_KEYS = ["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"];

/**
 * Normalize one keydown event into the chord string the shell parses.
 *
 * The rules match the canonical form in the shell's `shortcut_spec`: modifiers
 * are ordered Ctrl, Alt, Shift, Command and a single-character key is upper
 * case. A bare key or a modifier-only press yields an empty string, because the
 * shell rejects such a binding and the frontend must not send it.
 *
 * @param {object} event keyboard event; only `key` and the four modifier flags are read
 * @returns {string} chord string, empty when the press is not a usable chord
 * @author wei
 * @since 2026-12-17
 */
export function acceleratorFromEvent(event: {
  key?: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  metaKey?: boolean;
}): string {
  const key = event.key ?? "";
  if (!key || MODIFIER_KEYS.includes(key)) return "";
  const parts: string[] = [];
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (event.metaKey) parts.push("Command");
  if (parts.length === 0) return "";
  // The space bar reports a single space, which would render an unreadable
  // "Ctrl+ " chord
  const main = key === " " ? "Space" : key.length === 1 ? key.toUpperCase() : key;
  parts.push(main);
  return parts.join("+");
}

/**
 * Turn a shell error code into a readable message.
 *
 * The copy lives here rather than in the shell: the shell only carries a stable
 * code plus an English message, so the panel renders it in the active language
 * without touching the Rust string tables.
 *
 * @param {string} code error code returned by the shell
 * @returns {string} message for the active language
 * @author wei
 * @since 2026-12-17
 */
export function shortcutErrorNotice(code: string): string {
  switch (code) {
    case "shortcut_invalid":
      return "快捷键至少需要一个修饰键（Ctrl/Alt/Shift/Command），且只能有一个主键";
    case "shortcut_unsupported":
      return "这个按键不支持作为全局快捷键，请换一个";
    case "shortcut_conflict":
      return "这个组合已被其他应用占用，原绑定保持不变，请换一个组合";
    case "shortcut_unavailable":
      return "系统拒绝了这次注册，原绑定保持不变，请稍后重试";
    default:
      return "快捷键保存失败，原绑定保持不变";
  }
}

// Left click actions, mirroring TRAY_LEFT_CLICK_ACTIONS in the shell
const LEFT_CLICK_OPTIONS = [
  { value: "quickPanel", label: "Toggle quick panel" },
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

// Tray usage refresh intervals, mirroring TRAY_USAGE_INTERVALS in the shell
const TRAY_INTERVAL_OPTIONS = [
  { value: "30s", label: "30s" },
  { value: "1min", label: "1 min" },
  { value: "5min", label: "5 min" },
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
  shortcutError,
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
  // The binding in effect. The shell only reports the canonical value, and a
  // failed write leaves the snapshot untouched, so the input naturally shows the
  // previous binding without the frontend caching a last good value
  const shortcut = shell?.quickPanelShortcut ?? "";
  // Only an explicit "denied" is a hint: an unknown state means the OS has not
  // been asked yet, and a granted one needs no explanation
  const notifyPermission: NotifyPermissionState =
    shell?.notifyPermission === "denied"
      ? "denied"
      : shell?.notifyPermission === "granted"
        ? "granted"
        : "unknown";

  if (!trayAvailable) return null;

  return (
    <>
      <SectionHeader
        title="Menu bar & tray"
        description="Tray behavior and quick panel preferences"
      />
      <SectionBody>
        {/* Left click behaviour: what a single click on the tray icon does */}
        <Group>
          <Row
            label="Left-click action"
            hint="What a single click on the tray icon does"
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
        rather than disabling it, because a metric that can never render is noise. */}
            其它平台没有菜单栏文字，留着五个永远不生效的选项只会误导 */}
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

        {/* Tray usage display: reuses the existing controls and platform gating */}
        <Group>
          <Row
            label="Tray Token Usage"
            hint="Show token usage next to the tray icon (macOS only)"
          >
            <Switch
              name="trayUsageEnabled"
              label="Tray Token Usage"
              checked={shell?.trayUsageEnabled === true}
              disabled={trayUnsupported}
              onChange={(v: boolean) => onSettingChange?.("trayUsageEnabled", v)}
            />
          </Row>
          {/* Other platforms disable the switch itself, so the reason has to stay visible */}
          {trayUnsupported ? (
            <div className="px-4 py-3">
              <Notice tone="info">
                Tray usage display is available on macOS only
              </Notice>
            </div>
          ) : null}
          {shell?.trayUsageEnabled === true ? (
            <>
              <Row
                label="Tray data source"
                hint="Which source the tray number shows"
              >
                <Segmented
                  options={TRAY_SOURCE_OPTIONS}
                  value={traySource}
                  onChange={(v: string) => onSettingChange?.("trayUsageSource", v)}
                  group="tray-source"
                  disabled={trayUnsupported}
                />
              </Row>
              <Row label="Display period" hint="Usage window to display">
                <Segmented
                  options={TRAY_PERIOD_OPTIONS}
                  value={shell?.trayUsagePeriod || "day"}
                  onChange={(v: string) => onSettingChange?.("trayUsagePeriod", v)}
                  group="tray-period"
                  disabled={trayUnsupported}
                />
              </Row>
              <Row label="Refresh interval" hint="How often to update the number">
                <Segmented
                  options={TRAY_INTERVAL_OPTIONS}
                  value={shell?.trayUsageInterval || "1min"}
                  onChange={(v: string) => onSettingChange?.("trayUsageInterval", v)}
                  group="tray-interval"
                  disabled={trayUnsupported}
                />
              </Row>
              {!trayUnsupported && traySource === "local" && shell?.agentUsageEnabled === false ? (
                <div className="px-4 py-3">
                  <Notice tone="info">
                    Local session collection is off, so the tray number reads 0
                  </Notice>
                </div>
              ) : null}
            </>
          ) : null}
        </Group>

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

        {/* Notifications are off by default and only raise on an escalation. A
            denied permission is reported as such rather than leaving a switch that
            looks on while the system drops every alert */}
        <QuickPanelNotifySettings
          shell={{ quickPanelNotifications: shell?.quickPanelNotifications }}
          onSettingChange={changeSetting}
          permission={notifyPermission}
        />

        {/* Global shortcut: a recording input, where a pressed chord is written and clear writes an empty string */}
        <Group>
          <Row
            label="Global shortcut"
            hint="Show or hide the quick panel from anywhere; needs at least one modifier"
          >
            <div className="flex items-center gap-2">
              <input
                type="text"
                readOnly
                data-settings-input="quickPanelShortcut"
                aria-label="Global shortcut"
                value={shortcut}
                placeholder="Not set"
                onKeyDown={(event: any) => {
                  // Recording: the pressed chord becomes the new binding, and a
                  // press that is not a usable chord sends nothing
                  const next = acceleratorFromEvent(event);
                  if (!next) return;
                  event.preventDefault();
                  changeSetting("quickPanelShortcut", next);
                }}
                className="w-[168px] rounded-[8px] border border-border-subtle bg-surface-2 px-2 py-1 text-[12px] text-text-main"
              />
              {shortcut ? (
                <button
                  type="button"
                  data-settings-clear="quickPanelShortcut"
                  onClick={() => changeSetting("quickPanelShortcut", "")}
                  className="rounded-[8px] border border-border-subtle px-2 py-1 text-[12px] text-text-muted"
                >
                  Clear shortcut
                </button>
              ) : null}
            </div>
          </Row>
          {shortcutError ? (
            <div className="px-4 py-3">
              <Notice tone="error">{shortcutErrorNotice(shortcutError.code)}</Notice>
            </div>
          ) : null}
        </Group>
      </SectionBody>
    </>
  );
}
