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

/** 壳层设置快照里本段关心的字段 */
export interface TraySettingsShell {
  trayLeftClickAction?: string;
  /** 菜单栏指标：icon/tokens/cost/requests/lowestQuota（仅 macOS 生效） */
  trayMetric?: string;
  trayUsageEnabled?: boolean;
  trayUsagePeriod?: string;
  trayUsageInterval?: string;
  trayUsageSource?: string;
  quickPanelDefaultPage?: string;
  quickPanelRememberPage?: boolean;
  quickPanelAutoRefresh?: boolean;
  quickPanelRefreshInterval?: string;
  /** 全局快捷键的规范形式（如 `Ctrl+Shift+O`）；空串表示未绑定 */
  quickPanelShortcut?: string;
  /** 运行平台（载荷字段，不落盘）：macos / windows / linux */
  platform?: string;
  /** 本地会话采集开关（关闭时托盘本地数字恒为 0） */
  agentUsageEnabled?: boolean;
  /** 系统通知开关（默认关闭，仅在状态升级时提醒） */
  quickPanelNotifications?: boolean;
  /** Live OS notification permission: granted / denied / unknown (payload field) */
  notifyPermission?: string;
}

/** 壳层拒绝绑定后回传的错误：码用于查文案，message 用于排障 */
export interface ShortcutErrorInfo {
  code: string;
  message?: string;
}

export interface TraySettingsProps {
  /** 壳层设置快照（非壳环境为 undefined） */
  shell?: TraySettingsShell;
  /** 壳层设置写回回调 */
  onSettingChange?: (key: string, value: unknown) => void | Promise<void>;
  /** 最近一次快捷键写入失败（由宿主在 setSetting 抛错后传入） */
  shortcutError?: ShortcutErrorInfo | null;
  /** 进入主窗口的关注额度管理（额度页）；缺省时入口不跳转 */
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
        {/* 左键行为：单击托盘图标的默认动作 */}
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

        {/* 菜单栏指标：整组仅 macOS 呈现。非 macOS 不是禁用而是隐藏——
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
            {/* 最低剩余额度与关注范围强相关，入口放在同一分区里 */}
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

        {/* 托盘用量展示：沿用既有控件与平台禁用逻辑 */}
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
          {/* 非 macOS 开关本身被禁用，提示必须常显，否则用户永远看不到原因 */}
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

        {/* 快捷面板偏好：默认页面与自动刷新 */}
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

        {/* 系统通知：默认关闭，开启后仅在状态升级时提醒。权限被拒时如实提示，
            不做「开关看起来开着、系统却全丢掉」这种假象 */}
        <QuickPanelNotifySettings
          shell={{ quickPanelNotifications: shell?.quickPanelNotifications }}
          onSettingChange={changeSetting}
          permission={notifyPermission}
        />

        {/* 全局快捷键：录制式输入。用户按下组合即写入，清除写空串 */}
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
