import { useState, useEffect } from "react";
import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from "recharts";
import { formatCompactNumber } from "@/shared/utils";
import { translate } from "@/i18n/runtime";
import { buildUsageCostChartSeries, formatUsageMoney, type UsageCostSummary } from "@/shared/utils/usageMoney";

const fmtRequests = (n: number): string => String(n || 0);

/** 图表视图模式 */
type ViewMode = "tokens" | "requests" | "cost";

const VIEW_MODES: Array<{ value: ViewMode; label: string }> = [
  { value: "tokens", label: "Tokens" },
  { value: "requests", label: "Requests" },
  { value: "cost", label: "Cost" },
];

interface ViewConfig {
  dataKey: string;
  color: string;
  gradId: string;
  formatter: (value: number) => string;
  label: string;
}

const VIEW_CONFIG: Record<Exclude<ViewMode, "cost">, ViewConfig> = {
  tokens:   { dataKey: "tokens",   color: "#6366f1", gradId: "gradTokens",   formatter: formatCompactNumber,   label: "Tokens" },
  requests: { dataKey: "requests", color: "#14b8a6", gradId: "gradRequests", formatter: fmtRequests, label: "Requests" },
};

/** 使用趋势图表组件入参 */
interface UsageChartProps {
  /** 统计周期 */
  period?: string;
  /** 外部刷新信号 */
  refreshKey?: number;
  /** Pre-fetched chart rows passed from parent to avoid duplicate /api/usage/chart requests */
  externalData?: Array<Record<string, any>> | null;
  costSummary?: UsageCostSummary | null;
}

/**
 * 使用趋势图表组件
 * Displays token and request trends with silent refreshes
 *
 * @author wei
 * @since 2026-09-16
 * @param {Object} props 组件入参
 * @param {string} [props.period="day"] 统计周期
 * @param {number} [props.refreshKey=0] 外部刷新信号
 * @param {Array<Object> | null} [props.externalData] 外部传入的图表数据
 * @return {JSX.Element} 图表卡片
 */
export default function UsageChart({ period = "day", refreshKey = 0, externalData, costSummary }: UsageChartProps) {
  const [fetchedData, setFetchedData] = useState<Array<Record<string, any>>>([]);
  const [loading, setLoading] = useState<boolean>(externalData === undefined);
  const [viewMode, setViewMode] = useState<ViewMode>("tokens");

  // Skip self-fetch when parent already supplies chart data
  useEffect(() => {
    if (externalData !== undefined) {
      setLoading(false);
      return;
    }

    let ignore = false;

    fetch(`/api/usage/chart?period=${period}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!ignore && json) {
          setFetchedData(json);
        }
      })
      .catch((e) => {
        console.error("Failed to fetch chart data:", e);
      })
      .finally(() => {
        if (!ignore) {
          setLoading(false);
        }
      });

    return () => {
      ignore = true;
    };
  }, [period, refreshKey, externalData]);

  const data = externalData !== undefined ? (externalData || []) : fetchedData;
  const cfg = viewMode === "cost" ? null : VIEW_CONFIG[viewMode];
  const costSeries = buildUsageCostChartSeries(costSummary);
  const formatOriginalCost = (amount: number) => formatUsageMoney({ amount, currency: costSeries.originalCurrency }, 4);
  const formatUnknownCost = (amount: number) => formatUsageMoney({ amount, currency: null }, 4);
  const chartData = viewMode === "cost" ? costSeries.points : data;
  const hasData = viewMode === "cost"
    ? costSeries.hasData
    : data.some((row) => (row[cfg!.dataKey] || 0) > 0);
  const formatCost = (value: number) => formatUsageMoney({ amount: value, currency: costSeries.currency }, 4);

  return (
    <div className="uc-card uc-chart-card">
      <div className="uc-chart-head">
        <span className="uc-sec-title" style={{ marginBottom: 0 }}>
          <span className="material-symbols-outlined">bar_chart</span>
          {translate("Usage trend (hourly)")}
        </span>
        <div className="uc-seg">
          {VIEW_MODES.map((m) => (
            <button
              key={m.value}
              onClick={() => setViewMode(m.value)}
              className={viewMode === m.value ? "is-active" : ""}
            >
              {translate(m.label)}
            </button>
          ))}
        </div>
      </div>

      {loading ? (
        <div className="uc-chart-empty">Loading...</div>
      ) : !hasData ? (
        <div className="uc-chart-empty">{translate("No data for this period")}</div>
      ) : (
        <div className="uc-chart-body">
        <ResponsiveContainer width="100%" height={230}>
          <AreaChart data={chartData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
            <defs>
              <linearGradient id="gradTokens" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#6366f1" stopOpacity={0.25} />
                <stop offset="95%" stopColor="#6366f1" stopOpacity={0} />
              </linearGradient>
              <linearGradient id="gradRequests" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#14b8a6" stopOpacity={0.25} />
                <stop offset="95%" stopColor="#14b8a6" stopOpacity={0} />
              </linearGradient>
              <linearGradient id="gradReferenceCost" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#0d9488" stopOpacity={0.22} />
                <stop offset="95%" stopColor="#0d9488" stopOpacity={0} />
              </linearGradient>
              <linearGradient id="gradChannelCost" x1="0" y1="0" x2="0" y2="1">
                <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.2} />
                <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
              </linearGradient>
            </defs>
            <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.1} vertical={false} />
            <XAxis
              dataKey="label"
              tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }}
              tickLine={false}
              axisLine={false}
              interval="preserveStartEnd"
            />
            <YAxis
              tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }}
              tickLine={false}
              axisLine={false}
              tickFormatter={viewMode === "cost" ? formatCost : cfg!.formatter}
              width={50}
            />
            {viewMode === "cost" && costSeries.hasOriginalCosts && (
              <YAxis yAxisId="original" orientation="right" tickFormatter={formatOriginalCost} width={74} />
            )}
            {viewMode === "cost" && costSeries.hasUnknownCosts && (
              <YAxis yAxisId="unknown" orientation="right" hide={costSeries.hasOriginalCosts} tickFormatter={formatUnknownCost} width={74} />
            )}
            <Tooltip
              contentStyle={{
                backgroundColor: "var(--uc-surface)",
                border: "1px solid var(--uc-border)",
                borderRadius: "8px",
                fontSize: "12px",
                color: "var(--uc-text)",
              }}
              formatter={((value: any, name: string) => viewMode === "cost"
                ? [value == null ? "—" : (name === "unknownEstimate" ? formatUnknownCost : name.startsWith("original") ? formatOriginalCost : formatCost)(value),
                    translate(name === "unknownEstimate" || name === "reference" || name === "originalReference" ? "Est. Cost" : "Channel Cost")]
                : [cfg!.formatter(value), translate(cfg!.label)]) as any}
            />
            {viewMode === "cost" ? (
              <>
                <Area type="monotone" dataKey="reference" name="reference" stroke="#0d9488" strokeWidth={2} fill="url(#gradReferenceCost)" dot={{ r: 2 }} activeDot={{ r: 4 }} />
                <Area type="monotone" dataKey="channel" name="channel" stroke="#f59e0b" strokeWidth={2} fill="url(#gradChannelCost)" dot={{ r: 2 }} activeDot={{ r: 4 }} />
                {costSeries.hasUnknownCosts && <Area yAxisId="unknown" type="monotone" dataKey="unknownEstimate" name="unknownEstimate" stroke="#64748b" strokeDasharray="2 3" fill="none" dot={{ r: 2 }} />}
                {costSeries.hasOriginalCosts && (
                  <>
                    <Area yAxisId="original" type="monotone" dataKey="originalReference" name="originalReference" stroke="#0d9488" strokeDasharray="4 3" fill="none" dot={{ r: 2 }} />
                    <Area yAxisId="original" type="monotone" dataKey="originalChannel" name="originalChannel" stroke="#f59e0b" strokeDasharray="4 3" fill="none" dot={{ r: 2 }} />
                  </>
                )}
              </>
            ) : (
              <Area
                type="monotone"
                dataKey={cfg!.dataKey}
                stroke={cfg!.color}
                strokeWidth={2}
                fill={`url(#${cfg!.gradId})`}
                dot={false}
                activeDot={{ r: 4 }}
              />
            )}
          </AreaChart>
        </ResponsiveContainer>
        </div>
      )}
      {viewMode === "cost" && hasData && (
        <div className="uc-topo-legend" style={{ marginTop: 0 }}>
          <span><i className="uc-lg-dot" style={{ background: "#0d9488" }} />{translate("Est. Cost")}</span>
          <span><i className="uc-lg-dot" style={{ background: "#f59e0b" }} />{translate("Channel Cost")}</span>
        </div>
      )}
    </div>
  );
}
