// 菜单栏与托盘设置段。
//
// 这一段把原先混在「用量」里的托盘项迁出来，并接上快捷面板偏好：左键行为、
// 默认页面、记住上次页面、自动刷新与间隔。设置键与 Rust 侧
// `ShellSettings` 的 serde 名一一对应，取值白名单也照抄那边——前端不做
// 二次校验，非法值由壳层 normalize 回退默认。
//
// 后续的菜单栏指标、系统通知与全局快捷键都在本段继续扩展（各自一个 Group），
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
  /** 运行平台（载荷字段，不落盘）：macos / windows / linux */
  platform?: string;
  /** 本地会话采集开关（关闭时托盘本地数字恒为 0） */
  agentUsageEnabled?: boolean;
}

export interface TraySettingsProps {
  /** 壳层设置快照（非壳环境为 undefined） */
  shell?: TraySettingsShell;
  /** 壳层设置写回回调 */
  onSettingChange?: (key: string, value: unknown) => void | Promise<void>;
  /** 进入主窗口的关注额度管理（额度页）；缺省时入口不跳转 */
  onManageQuota?: () => void;
}

/**
 * 本段已实现的分区，顺序即渲染顺序。
 *
 * 写成常量是为了让「托盘设置只在这一个文件里增长」可被测试断言：后续工单加
 * Group 时先改这里，顺序就不会被后来的插入打乱。
 */
export const TRAY_GROUPS = ["leftClick", "metrics", "trayUsage", "quickPanel"] as const;

/**
 * 后续工单在本段扩展的分区占位（顺序即最终渲染顺序）。
 *
 * 只占位置、不渲染控件：这几个分区各自依赖尚未交付的壳侧能力
 * （全局快捷键注册、菜单栏指标渲染、系统通知权限），先放出可交互的假开关
 * 会让用户以为设置已经生效。实现时把它们并入 TRAY_GROUPS 并删掉这里的条目。
 */
export const TRAY_RESERVED_GROUPS = ["shortcuts", "notifications"] as const;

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

// 快捷面板自动刷新间隔（与壳层 QUICK_PANEL_REFRESH_INTERVALS 一一对应）
const PANEL_INTERVAL_OPTIONS = [
  { value: "15s", label: "15s" },
  { value: "30s", label: "30s" },
  { value: "60s", label: "60s" },
];

/**
 * 菜单栏与托盘设置段
 *
 * @param {TraySettingsProps} props 组件属性
 * @returns {JSX.Element} 托盘行为与快捷面板偏好设置
 * @author wei
 * @since 2026-12-17
 */
export default function TraySettings({ shell, onSettingChange, onManageQuota }: TraySettingsProps) {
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
  // 间隔档位同理：旧壳可能存了已下线的值（如 5s），回落默认而不是留一个空选中
  const refreshInterval = PANEL_INTERVAL_OPTIONS.some(
    (o) => o.value === shell?.quickPanelRefreshInterval,
  )
    ? (shell?.quickPanelRefreshInterval as string)
    : "30s";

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
              onChange={(v: string) => onSettingChange?.("quickPanelDefaultPage", v)}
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
              onChange={(v: boolean) => onSettingChange?.("quickPanelRememberPage", v)}
            />
          </Row>
          <Row
            label="Auto refresh"
            hint="Refresh the panel while it stays open"
          >
            <Switch
              name="quickPanelAutoRefresh"
              label="Auto refresh"
              checked={shell?.quickPanelAutoRefresh !== false}
              onChange={(v: boolean) => onSettingChange?.("quickPanelAutoRefresh", v)}
            />
          </Row>
          <Row label="Auto refresh interval" hint="How often the panel refreshes">
            <Segmented
              options={PANEL_INTERVAL_OPTIONS}
              value={refreshInterval}
              onChange={(v: string) => onSettingChange?.("quickPanelRefreshInterval", v)}
              group="quick-panel-refresh-interval"
              disabled={shell?.quickPanelAutoRefresh === false}
            />
          </Row>
        </Group>
      </SectionBody>
    </>
  );
}
