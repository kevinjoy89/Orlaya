// Usage settings: the period basis for statistics (gateway settings)
//
// 口径存在网关 settings 表（usagePeriodMode），面板与托盘共用同一份：
// - 自然周期：今日 / 本周一至今 / 本月 1 日至今 / 今年 1 月 1 日至今
// - 滑动窗口：过去 24 小时 / 7 天 / 30 天 / 365 天
//
// The tray usage controls (switch, data source, period, refresh interval) moved
// to the menu bar and tray section (TraySettings). Those are shell settings and do
// not share storage with the gateway settings read from /api/settings here, so
// mixing them in one section would give "Usage" two sources and leave users
// unsure where a change was saved.
import { useEffect, useState } from "react";
import { Group, Row, SectionBody, SectionHeader, Segmented, Switch } from "./parts";

/** 周期口径取值 */
type PeriodMode = "calendar" | "rolling";

type UsagePreferences = {
  usagePeriodMode: PeriodMode;
  usageCostCurrency: "USD" | "CNY";
  maskAccountInfo: boolean;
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
  };
}

const MODE_OPTIONS = [
  { value: "calendar", label: "Natural periods" },
  { value: "rolling", label: "Rolling windows" },
];

const CURRENCY_OPTIONS = ["USD", "CNY"].map((currency) => ({
  value: currency,
  label: currency,
}));

/**
 * 用量设置段
 *
 * @returns {JSX.Element} period basis and display currency controls
 * @author wei
 * @since 2026-11-08
 */
export default function UsageSettings() {
  const [preferences, setPreferences] = useState<UsagePreferences>({
    usagePeriodMode: "calendar",
    usageCostCurrency: "USD",
    maskAccountInfo: true,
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

  return (
    <>
      {/* 页头与其他分段一致：SectionHeader 为吸顶头，SectionBody 才是内容容器 */}
      <SectionHeader title="Usage" description="Statistics scope and cost display" />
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
      </SectionBody>
    </>
  );
}
