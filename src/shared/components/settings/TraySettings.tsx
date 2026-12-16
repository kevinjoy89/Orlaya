// 菜单栏与托盘设置段。
//
// 这一段把原先混在「用量」里的托盘项迁出来，并接上快捷面板偏好：左键行为、
// 默认页面、记住上次页面、自动刷新与间隔。设置键与 Rust 侧
// `ShellSettings` 的 serde 名一一对应，取值白名单也照抄那边——前端不做
// 二次校验，非法值由壳层 normalize 回退默认。
//
// 后续的菜单栏指标与系统通知都在本段继续扩展（各自一个 Group），
// 这样「托盘相关的开关都在同一处」这个承诺不会因为后续工单而分裂。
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
 * 本段已实现的分区，顺序即渲染顺序。
 *
 * 写成常量是为了让「托盘设置只在这一个文件里增长」可被测试断言：后续工单加
 * Group 时先改这里，顺序就不会被后来的插入打乱。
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
 * 后续工单在本段扩展的分区占位（顺序即最终渲染顺序）。
 *
 * 只占位置、不渲染控件：这几个分区各自依赖尚未交付的壳侧能力
 * （菜单栏指标渲染、系统通知权限），先放出可交互的假开关
 * 会让用户以为设置已经生效。实现时把它们并入 TRAY_GROUPS 并删掉这里的条目。
 */
export const TRAY_RESERVED_GROUPS: readonly string[] = [];

// 只按下修饰键时 keydown 的 key 值；这些不算一次组合，避免录制过程中把
// 「刚按住 Ctrl」当成一个绑定写出去
const MODIFIER_KEYS = ["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock"];

/**
 * 把一次 keydown 事件归一成壳层能解析的组合键字符串。
 *
 * 归一规则与壳层 `shortcut_spec` 的规范形式一致：修饰键顺序固定为
 * Ctrl → Alt → Shift → Command，主键单字符大写。没有修饰键、或只按了修饰键时
 * 返回空串——壳层会拒绝这种绑定，前端在这里就不产出，避免把无效值发下去。
 *
 * @param {object} event 键盘事件（只需 key 与四个修饰位）
 * @returns {string} 组合键字符串；不构成有效组合时为空串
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
  // 空格键的 key 是一个空格字符，直接拼进去会得到 "Ctrl+ " 这种不可读的值
  const main = key === " " ? "Space" : key.length === 1 ? key.toUpperCase() : key;
  parts.push(main);
  return parts.join("+");
}

/**
 * 把壳层返回的错误码翻成可读提示。
 *
 * 文案留在前端而不是壳层：壳层的错误只带稳定的码与英文 message，
 * 面板按当前语言渲染，不必为了一个提示去改 Rust 侧的字典。
 *
 * @param {string} code 壳层返回的错误码
 * @returns {string} 面向用户的中文提示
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

// 左键单击动作（与壳层 TRAY_LEFT_CLICK_ACTIONS 一一对应）
const LEFT_CLICK_OPTIONS = [
  { value: "quickPanel", label: "Toggle quick panel" },
  { value: "mainWindow", label: "Open main window" },
];

// 菜单栏指标（与壳层 TRAY_METRICS 一一对应）。取值与顺序都是契约：
// 首项是仅图标，也是旧配置的回落值。
export const TRAY_METRIC_OPTIONS = [
  { value: "icon", label: "Icon only" },
  { value: "tokens", label: "Total tokens" },
  { value: "cost", label: "Reference cost" },
  { value: "requests", label: "Requests" },
  { value: "lowestQuota", label: "Lowest remaining quota" },
];

// 托盘用量展示周期（与壳层 TRAY_USAGE_PERIODS 一一对应）
const TRAY_PERIOD_OPTIONS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
  { value: "all", label: "All" },
];

// 托盘用量刷新间隔（与壳层 TRAY_USAGE_INTERVALS 一一对应）
const TRAY_INTERVAL_OPTIONS = [
  { value: "30s", label: "30s" },
  { value: "1min", label: "1 min" },
  { value: "5min", label: "5 min" },
];

// 托盘数据源（与壳层 TRAY_USAGE_SOURCES 一一对应）
const TRAY_SOURCE_OPTIONS = [
  { value: "gateway", label: "Orlaya" },
  { value: "local", label: "Local Sessions" },
];

// 快捷面板默认页面（与壳层 QUICK_PANEL_DEFAULT_PAGES 一一对应）
const DEFAULT_PAGE_OPTIONS = [
  { value: "overview", label: "Overview" },
  { value: "quota", label: "Quota" },
  { value: "usage", label: "Usage" },
  { value: "routing", label: "Routing" },
];

/**
 * 菜单栏与托盘设置段
 *
 * @param {TraySettingsProps} props 组件属性
 * @returns {JSX.Element} 托盘行为与快捷面板偏好设置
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
  // 托盘设置只在壳内可用（浏览器形态下 window 桥不存在，本段由分段表 gate）
  const trayAvailable = Boolean(shell && onSettingChange);
  // 托盘数字仅 macOS 生效；platform 缺失（旧壳）时按可用渲染，避免前端比壳侧更早禁用
  const trayUnsupported = Boolean(shell?.platform && shell.platform !== "macos");
  // 非法值回落默认源，与壳侧 normalize 的白名单保持一致
  const traySource = shell?.trayUsageSource === "local" ? "local" : "gateway";
  // 左键动作与默认页面的非法值同样回落默认，避免分段控件没有选中项
  const leftClick = shell?.trayLeftClickAction === "mainWindow" ? "mainWindow" : "quickPanel";
  // 菜单栏指标：非法或缺失时先看旧开关——它为真说明升级前显示的是 Token，
  // 否则是纯图标。这样升级不会改变用户当前看到的东西。
  const metric = TRAY_METRIC_OPTIONS.some((o) => o.value === shell?.trayMetric)
    ? (shell?.trayMetric as string)
    : shell?.trayUsageEnabled === true
      ? "tokens"
      : "icon";
  const defaultPage = DEFAULT_PAGE_OPTIONS.some((o) => o.value === shell?.quickPanelDefaultPage)
    ? (shell?.quickPanelDefaultPage as string)
    : "overview";
  // 当前生效的绑定。壳层只回传规范化后的值；写入失败时快照不变，
  // 输入框因此自然回显旧绑定，不需要前端另存一份「上次成功的值」。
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
                  // 录制：按下的组合直接成为新绑定；不构成有效组合时什么也不发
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
