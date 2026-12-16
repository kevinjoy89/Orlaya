// 用量设置：统计周期口径（网关设置）+ 托盘用量展示（壳设置）
//
// 口径存在网关 settings 表（usagePeriodMode），面板与托盘共用同一份：
// - 自然周期：今日 / 本周一至今 / 本月 1 日至今 / 今年 1 月 1 日至今
// - 滑动窗口：过去 24 小时 / 7 天 / 30 天 / 365 天
//
// 托盘这组是壳层设置（window.orlayaShell.setSetting），非壳环境不渲染
import { useEffect, useState } from "react";
import { Group, Notice, Row, SectionBody, SectionHeader, Segmented, Switch } from "./parts";
import {
  QuickPanelRefreshSettingsRows,
  readQuickPanelRefreshForm,
} from "./QuickPanelRefreshSettings";
import type { QuickPanelRefreshSettings } from "@/panel/pages/quick-panel/refresh/refreshSettings";

/** Event other quick panel views listen to after a refresh preference change. */
export const QUICK_PANEL_REFRESH_SETTINGS_EVENT = "orlaya:quick-panel-refresh-settings-changed";

/** 周期口径取值 */
type PeriodMode = "calendar" | "rolling";

type UsagePreferences = {
  usagePeriodMode: PeriodMode;
  usageCostCurrency: "USD" | "CNY";
  maskAccountInfo: boolean;
  quickPanelRefresh: QuickPanelRefreshSettings;
};

/**
 * Normalize the gateway usage preferences returned by /api/settings
 *
 * @param {any} data Raw settings response
 * @return {UsagePreferences} Safe preference values with masking on by default
 */
export function readUsagePreferences(data: any): UsagePreferences {
  return {
    usagePeriodMode: data?.usagePeriodMode === "rolling" ? "rolling" : "calendar",
    usageCostCurrency: data?.usageCostCurrency === "CNY" ? "CNY" : "USD",
    // Account masking is a privacy default: only an explicit false turns it off
    maskAccountInfo: data?.maskAccountInfo !== false,
    quickPanelRefresh: readQuickPanelRefreshForm(data),
  };
}

/** 托盘数据源取值（壳层 trayUsageSource；旧值 orlaya 由壳层 normalize 成 gateway） */
type TraySource = "gateway" | "local";

/** 用量设置组件的入参（托盘部分由壳层设置驱动） */
interface UsageSettingsProps {
  /** 壳层设置快照（非壳环境为 undefined） */
  shell?: {
    trayUsageEnabled?: boolean;
    trayUsagePeriod?: string;
    trayUsageInterval?: string;
    trayUsageSource?: string;
    /** 运行平台（载荷字段，不落盘）：macos / windows / linux */
    platform?: string;
    /** 本地会话采集开关（关闭时托盘本地数字恒为 0） */
    agentUsageEnabled?: boolean;
  };
  /** 壳层设置写回回调 */
  onSettingChange?: (key: string, value: unknown) => void | Promise<void>;
}

const MODE_OPTIONS = [
  { value: "calendar", label: "Natural periods" },
  { value: "rolling", label: "Rolling windows" },
];

const CURRENCY_OPTIONS = ["USD", "CNY"].map((currency) => ({
  value: currency,
  label: currency,
}));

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

/**
 * 用量设置段
 *
 * @param {UsageSettingsProps} props 组件属性
 * @returns {JSX.Element} 周期口径与托盘用量设置
 * @author wei
 * @since 2026-11-08
 */
export default function UsageSettings({ shell, onSettingChange }: UsageSettingsProps) {
  const [preferences, setPreferences] = useState<UsagePreferences>({
    usagePeriodMode: "calendar",
    usageCostCurrency: "USD",
    maskAccountInfo: true,
    quickPanelRefresh: readQuickPanelRefreshForm({}),
  });
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    fetch("/api/settings")
      .then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.json();
      })
      .then((data) => {
        if (!alive) return;
        setPreferences(readUsagePreferences(data));
      })
      .catch((err) => console.error("Failed to load usage settings:", err))
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, []);

  const changePreference = async <Key extends keyof UsagePreferences>(key: Key, next: UsagePreferences[Key]) => {
    if (next === preferences[key] || loading || saving) return;
    setPreferences({ ...preferences, [key]: next });
    setSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ [key]: next }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      if (key === "usageCostCurrency") {
        window.dispatchEvent(new Event("orlaya:usage-cost-currency-changed"));
      }
    } catch (err) {
      console.error("Failed to save usage settings:", err);
      setPreferences(preferences);
    } finally {
      setSaving(false);
    }
  };

  // Persist one quick panel refresh preference. The gateway stores the two keys
  // separately, and the interval is written even while auto refresh is off so
  // re-enabling restores the user's choice instead of resetting it to 30s
  const changeQuickPanelRefresh = async (patch: {
    quickPanelAutoRefresh?: boolean;
    quickPanelRefreshInterval?: number;
  }) => {
    if (loading || saving) return;
    const next: QuickPanelRefreshSettings = {
      autoRefresh: patch.quickPanelAutoRefresh ?? preferences.quickPanelRefresh.autoRefresh,
      intervalSeconds:
        (patch.quickPanelRefreshInterval as QuickPanelRefreshSettings["intervalSeconds"]) ??
        preferences.quickPanelRefresh.intervalSeconds,
    };
    if (
      next.autoRefresh === preferences.quickPanelRefresh.autoRefresh &&
      next.intervalSeconds === preferences.quickPanelRefresh.intervalSeconds
    ) {
      return;
    }
    setPreferences({ ...preferences, quickPanelRefresh: next });
    setSaving(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          quickPanelAutoRefresh: next.autoRefresh,
          quickPanelRefreshInterval: next.intervalSeconds,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      window.dispatchEvent(new Event(QUICK_PANEL_REFRESH_SETTINGS_EVENT));
    } catch (err) {
      console.error("Failed to save quick panel refresh settings:", err);
      setPreferences(preferences);
    } finally {
      setSaving(false);
    }
  };

  // 托盘设置只在壳内可用（浏览器形态已移除，这里保留防御）
  const trayAvailable = Boolean(shell && onSettingChange);
  // 托盘数字仅 macOS 生效；platform 缺失（旧壳）时按可用渲染，避免前端比壳侧更早禁用
  const trayUnsupported = Boolean(shell?.platform && shell.platform !== "macos");
  // 非法值回落默认源，与壳侧 normalize 的白名单保持一致
  const traySource: TraySource = shell?.trayUsageSource === "local" ? "local" : "gateway";

  return (
    <>
      {/* 页头与其他分段一致：SectionHeader 为吸顶头，SectionBody 才是内容容器 */}
      <SectionHeader
        title="Usage"
        description="Statistics scope and tray usage display"
      />
      <SectionBody>
        <Group className="">
          <Row
            label="Period scope"
            hint="Natural: today / this week / this month / this year. Rolling: last 24 hours / 7 / 30 / 365 days."
          >
            <Segmented
              options={MODE_OPTIONS}
              value={preferences.usagePeriodMode}
              onChange={(next: PeriodMode) => changePreference("usagePeriodMode", next)}
              group="usage-period"
              disabled={loading || saving}
            />
          </Row>
          <Row label="Display currency" hint="Currency used to display usage costs.">
            <Segmented
              options={CURRENCY_OPTIONS}
              value={preferences.usageCostCurrency}
              onChange={(next: UsagePreferences["usageCostCurrency"]) => changePreference("usageCostCurrency", next)}
              group="usage-cost-currency"
              disabled={loading || saving}
            />
          </Row>
          <Row
            label="Mask account details"
            hint="Hide account names and email addresses in the quick panel"
          >
            <Switch
              name="maskAccountInfo"
              label="Mask account details"
              checked={preferences.maskAccountInfo}
              disabled={loading || saving}
              onChange={(next: boolean) => changePreference("maskAccountInfo", next)}
            />
          </Row>
        </Group>

        {/* The quick panel refresh preference is a gateway setting, so it is
            available in the browser form as well as inside the desktop shell */}
        <Group className="">
          <QuickPanelRefreshSettingsRows
            settings={preferences.quickPanelRefresh}
            onChange={changeQuickPanelRefresh}
            disabled={loading || saving}
          />
        </Group>

        {trayAvailable ? (
          <Group className="">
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
        ) : null}
      </SectionBody>
    </>
  );
}
