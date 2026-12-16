import { Suspense, useEffect, useState } from "react";
import { useNavigate, useSearchParams as useRouterSearchParams } from "react-router";
import { CardSkeleton } from "@/shared/components";
import UsageStats from "@/shared/components/UsageStats";
import RequestDetailsTab from "./components/RequestDetailsTab";
import AgentUsageTab from "./components/AgentUsageTab";
import AgentUsageEventsTab from "./components/AgentUsageEventsTab";
import UsageRefreshControl from "./components/UsageRefreshControl";
import { useUsageAutoRefresh } from "./hooks/useUsageAutoRefresh";
import { notifyTrayUsageRefresh } from "@/shared/utils/tauri";
import "./usage-cockpit.css";

const PERIODS = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
  { value: "year", label: "Year" },
  { value: "all", label: "All" },
];

// 视图类型：概览与明细
const TABS = [
  { value: "overview", label: "Overview" },
  { value: "details", label: "Details" },
];

// 数据源：Orlaya 转发统计与本地会话（壳侧只读采集）
const SOURCES = [
  { value: "gateway", label: "Orlaya" },
  { value: "local", label: "Local Sessions" },
];

export default function UsagePage() {
  return (
    <Suspense fallback={<CardSkeleton />}>
      <UsageContent />
    </Suspense>
  );
}

function UsageContent() {
  const [searchParams] = useRouterSearchParams();
  const navigate = useNavigate();

  const [period, setPeriod] = useState("day");
  // 数据源默认 Orlaya（转发统计是产品主体）；source=local 可直达本地会话视图，
  // 与 tab 一样写进 URL，刷新与分享保持原样
  const sourceFromUrl = searchParams.get("source");
  // Legacy URLs carrying source=orlaya keep working — they map to gateway.
  const [dataSource, setDataSource] = useState(
    sourceFromUrl === "local" ? "local" : "gateway",
  );

  const handleSourceChange = (next: string) => {
    setDataSource(next);
    const params = new URLSearchParams(searchParams.toString());
    if (next === "local") params.set("source", "local");
    else params.delete("source");
    navigate(`/dashboard/usage?${params.toString()}`, { preventScrollReset: true });
  };

  // 使用情况页面自动刷新控制 Hook
  const {
    enabled,
    setEnabled,
    intervalSec,
    setIntervalSec,
    isRefreshing,
    refreshKey,
    lastUpdatedAt,
    markUpdatedAt,
    triggerRefresh,
  } = useUsageAutoRefresh();

  // Data source or period changes switch the stats scope; refresh the displayed timestamp
  // and pull the tray once so both views stay aligned
  useEffect(() => {
    markUpdatedAt();
    void notifyTrayUsageRefresh();
  }, [dataSource, period, markUpdatedAt]);

  const tabFromUrl = searchParams.get("tab");
  const activeTab =
    tabFromUrl && ["overview", "details"].includes(tabFromUrl)
      ? tabFromUrl
      : "overview";

  const handleTabChange = (value: string) => {
    if (value === activeTab) return;
    const params = new URLSearchParams(searchParams.toString());
    params.set("tab", value);
    navigate(`/dashboard/usage?${params.toString()}`, { preventScrollReset: true });
  };

  return (
    <div className="usage-cockpit flex min-w-0 flex-col gap-5">
      {/* 顶部控制栏：粘性玻璃条，左侧为视图与数据源，右侧为周期与刷新 */}
      <div className="uc-toolbar">
        <nav className="uc-tabs" role="tablist" aria-label="Views">
          {TABS.map((tab) => {
            const active = activeTab === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleTabChange(tab.value)}
                className={`uc-tab${active ? " is-active" : ""}`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        <span className="uc-tb-sep" aria-hidden="true" />

        <div className="uc-pills">
          {SOURCES.map((source) => {
            const active = dataSource === source.value;
            return (
              <button
                key={source.value}
                type="button"
                aria-pressed={active}
                onClick={() => handleSourceChange(source.value)}
                className={`uc-pill${active ? " is-active" : ""}`}
              >
                <span className="uc-dot" aria-hidden="true" />
                {source.label}
              </button>
            );
          })}
        </div>

        <div className="uc-tb-right">
          {activeTab === "overview" && (
            <div className="uc-period" role="group" aria-label="Period">
              {PERIODS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  aria-pressed={period === item.value}
                  onClick={() => setPeriod(item.value)}
                  className={period === item.value ? "is-active" : ""}
                >
                  {item.label}
                </button>
              ))}
            </div>
          )}
          <UsageRefreshControl
            enabled={enabled}
            onToggleEnabled={setEnabled}
            intervalSec={intervalSec}
            onChangeIntervalSec={setIntervalSec}
            isRefreshing={isRefreshing}
            lastUpdatedAt={lastUpdatedAt}
            onManualRefresh={triggerRefresh}
            className="uc-refresh"
          />
        </div>
      </div>

      {activeTab === "overview" && dataSource === "gateway" && (
        <Suspense fallback={<CardSkeleton />}>
          <UsageStats
            period={period}
            setPeriod={setPeriod}
            hidePeriodSelector
            refreshKey={refreshKey}
          />
        </Suspense>
      )}
      {activeTab === "overview" && dataSource === "local" && (
        <AgentUsageTab period={period} refreshKey={refreshKey} />
      )}
      {activeTab === "details" && dataSource === "gateway" && (
        <RequestDetailsTab refreshKey={refreshKey} />
      )}
      {activeTab === "details" && dataSource === "local" && (
        <AgentUsageEventsTab refreshKey={refreshKey} />
      )}
    </div>  );
}