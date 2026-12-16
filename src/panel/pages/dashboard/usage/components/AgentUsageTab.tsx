import { useEffect, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { translate } from "@/i18n/runtime";
import { formatCompactNumber } from "@/shared/utils";
import { buildUsageCostChartSeries, formatUsageMoney } from "@/shared/utils/usageMoney";
import { Kpi } from "./OverviewCards";
import { useUsageCostSummary } from "./useUsageCostSummary";
import { agentToolIcon, agentToolName } from "@/shared/constants/agentTools";

// Match the number formatting in OverviewCards
const fmt = (n: number | null | undefined) => new Intl.NumberFormat().format(n || 0);

// 分组行形状（/api/agent-usage/summary 的 byTool/byModel 数组元素）
interface GroupRow {
  key: string;
  requests: number;
  tokens: number;
}

// 图表分桶行形状（buckets 数组元素）
interface BucketRow {
  key: string;
  requests: number;
  tokens: number;
}

interface ChartBucketRow {
  key: string;
  label?: string;
  requests?: number;
  tokens?: number;
  reference?: number | null;
  channel?: number | null;
}

// 三口径聚合形状
interface Triple {
  requests: number;
  tokens: number;
  cacheRead: number;
  cacheMiss: number;
  prompt: number;
  completion: number;
}

// 概览聚合响应形状
interface AgentSummary {
  direct: Triple;
  viaGateway: Triple;
  total: Triple;
  buckets: BucketRow[];
  byTool: GroupRow[];
  byModel: GroupRow[];
}

// 趋势图展示维度
type ChartMode = "tokens" | "requests" | "cost";

const CHART_MODES: Array<{
  value: ChartMode;
  label: string;
  color: string;
  gradId: string;
}> = [
  { value: "tokens", label: "Tokens", color: "#6366f1", gradId: "agentGradTokens" },
  { value: "requests", label: "Requests", color: "#14b8a6", gradId: "agentGradRequests" },
  { value: "cost", label: "Cost", color: "#f59e0b", gradId: "agentGradCost" },
];

interface AgentUsageTabProps {
  period: string;
  refreshKey?: number;
}

/**
 * 本地会话概览区块：KPI 带 + 趋势图 + 按工具/模型 Top 10
 *
 * @param props.period 顶部周期筛选
 * @param props.refreshKey 自动刷新信号
 * @returns 本地会话概览区块
 */
export default function AgentUsageTab({ period, refreshKey = 0 }: AgentUsageTabProps) {
  const [summary, setSummary] = useState<AgentSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [chartMode, setChartMode] = useState<ChartMode>("tokens");
  const usageCosts = useUsageCostSummary("local", period, refreshKey);

  // 周期或刷新信号变化时重新拉取聚合数据
  useEffect(() => {
    let alive = true;
    fetch(`/api/agent-usage/summary?period=${encodeURIComponent(period)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (alive && data) setSummary(data);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoading(false);
      });
    return () => {
      alive = false;
    };
  }, [period, refreshKey]);

  if (loading && !summary) {
    return (
      <div className="flex items-center justify-center py-12" style={{ color: "var(--uc-muted)" }}>
        <span className="material-symbols-outlined animate-spin" style={{ fontSize: 32 }}>progress_activity</span>
      </div>
    );
  }

  // 空态：本视图只反映本地会话，同周期无事件时给出说明
  if (!summary || summary.total.requests === 0) {
    return (
      <div className="uc-card" style={{ padding: "18px 20px" }}>
        <p className="uc-kpi-sub" style={{ marginTop: 0, whiteSpace: "normal", lineHeight: 1.7 }}>
          {translate("No local session usage recorded yet. Orlaya reads the local logs of AI coding tools (Claude Code, Codex, OpenCode and 27 more) read-only and aggregates their token usage here.")}
        </p>
      </div>
    );
  }

  const cfg = CHART_MODES.find((m) => m.value === chartMode) ?? CHART_MODES[0];
  const costSeries = buildUsageCostChartSeries(usageCosts);
  const formatOriginalCost = (amount: number) => formatUsageMoney({ amount, currency: costSeries.originalCurrency }, 4);
  const formatUnknownCost = (amount: number) => formatUsageMoney({ amount, currency: null }, 4);
  const chartData: ChartBucketRow[] = chartMode === "cost" ? costSeries.points : summary.buckets;
  const hasChartData = chartMode === "cost"
    ? costSeries.hasData
    : summary.buckets.some((bucket) => (bucket[chartMode] || 0) > 0);
  const isHourly = chartMode === "cost"
    ? costSeries.isHourly
    : /^\d{2}$/.test(summary.buckets?.[0]?.key ?? "");
  const formatChartValue = (value: number) => chartMode === "cost"
    ? formatUsageMoney({ amount: value, currency: costSeries.currency }, 4)
    : formatCompactNumber(value);

  const cacheHit = summary.total.cacheRead || 0;
  const cacheDenom = cacheHit + (summary.total.cacheMiss || 0);
  const cacheRate = cacheDenom > 0 ? (cacheHit / cacheDenom) * 100 : null;
  const cacheRateText = cacheRate == null ? "—" : `${cacheRate.toFixed(1)}%`;

  return (
    <div className="uc-view">
      <div className="uc-card uc-kpi-band">
        <Kpi
          icon="account_tree"
          iconClass="c1"
          label={translate("Total Requests")}
          value={formatCompactNumber(summary.total.requests)}
          title={fmt(summary.total.requests)}
          valueClass="t-teal"
          sub={
            <>
              {translate(`${formatCompactNumber(summary.byTool.length)} tools`)}
              {" · "}
              {translate(`${formatCompactNumber(summary.byModel.length)} models`)}
            </>
          }
        />
        <Kpi
          icon="bar_chart"
          iconClass="c2"
          label={translate("Total Tokens")}
          value={formatCompactNumber(summary.total.tokens)}
          title={fmt(summary.total.tokens)}
          valueClass="t-indigo"
          sub={translate("Read-only local collection")}
        />
        <Kpi
          icon="move_to_inbox"
          iconClass="c3"
          label={translate("Total Input Tokens")}
          value={formatCompactNumber(summary.total.prompt)}
          title={fmt(summary.total.prompt)}
          valueClass="t-blue"
          sub={translate("includes cached")}
        />
        <Kpi
          icon="donut_large"
          iconClass="c4"
          label={translate("Cached Tokens")}
          value={formatCompactNumber(cacheHit)}
          title={
            cacheRate == null
              ? "No input tokens in this period"
              : `${fmt(cacheHit)} cached / ${fmt(cacheDenom)} input tokens`
          }
          valueClass="t-green"
          sub={<>{cacheRateText} {translate("hit rate")}</>}
        />
        <Kpi
          icon="outbox"
          iconClass="c4"
          label={translate("Output Tokens")}
          value={formatCompactNumber(summary.total.completion)}
          title={fmt(summary.total.completion)}
          valueClass="t-green"
          sub={translate("generated by tools")}
        />
      </div>

      <div className="uc-card uc-chart-card">
        <div className="uc-chart-head">
          <span className="uc-sec-title" style={{ marginBottom: 0 }}>
            <span className="material-symbols-outlined">bar_chart</span>
            {translate("Local session trend (hourly)")}
          </span>
          <div className="uc-seg">
            {CHART_MODES.map((mode) => (
              <button
                key={mode.value}
                onClick={() => setChartMode(mode.value)}
                className={chartMode === mode.value ? "is-active" : ""}
              >
                {translate(mode.label)}
              </button>
            ))}
          </div>
        </div>

        {!hasChartData ? (
          <div className="uc-chart-empty">{translate("No data for this period")}</div>
        ) : (
          <div className="uc-chart-body">
            <ResponsiveContainer width="100%" height={230}>
              <AreaChart data={chartData} margin={{ top: 4, right: 8, left: 0, bottom: 0 }}>
                <defs>
                  {CHART_MODES.map((mode) => (
                    <linearGradient key={mode.gradId} id={mode.gradId} x1="0" y1="0" x2="0" y2="1">
                      <stop offset="5%" stopColor={mode.color} stopOpacity={0.25} />
                      <stop offset="95%" stopColor={mode.color} stopOpacity={0} />
                    </linearGradient>
                  ))}
                  <linearGradient id="agentGradReferenceCost" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#0d9488" stopOpacity={0.22} />
                    <stop offset="95%" stopColor="#0d9488" stopOpacity={0} />
                  </linearGradient>
                  <linearGradient id="agentGradChannelCost" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#f59e0b" stopOpacity={0.2} />
                    <stop offset="95%" stopColor="#f59e0b" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" strokeOpacity={0.1} vertical={false} />
                <XAxis
                  dataKey={chartMode === "cost" ? "label" : "key"}
                  tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }}
                  tickLine={false}
                  axisLine={false}
                  interval={chartMode === "cost" || !isHourly ? "preserveStartEnd" : 2}
                  tickFormatter={(value: string) => (chartMode !== "cost" && isHourly ? `${value}:00` : value)}
                />
                <YAxis
                  tick={{ fontSize: 10, fill: "currentColor", fillOpacity: 0.5 }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={formatChartValue}
                  width={50}
                />
                {chartMode === "cost" && costSeries.hasOriginalCosts && (
                  <YAxis yAxisId="original" orientation="right" tickFormatter={formatOriginalCost} width={74} />
                )}
                {chartMode === "cost" && costSeries.hasUnknownCosts && (
                  <YAxis yAxisId="unknown" orientation="right" hide={costSeries.hasOriginalCosts} tickFormatter={formatUnknownCost} width={74} />
                )}
                <Tooltip
                  contentStyle={{
                    backgroundColor: "var(--uc-surface)",
                    border: "1px solid var(--uc-border)",
                    borderRadius: "8px",
                    fontSize: "12px",
                  }}
                  labelFormatter={(label: string) => (chartMode !== "cost" && isHourly ? `${label}:00` : label)}
                  formatter={(value: number, name: string) => chartMode === "cost"
                    ? [(name === "unknownEstimate" ? formatUnknownCost : name.startsWith("original") ? formatOriginalCost : formatChartValue)(value),
                    translate(name === "unknownEstimate" || name === "reference" || name === "originalReference" ? "Est. Cost" : "Channel Cost")]
                    : [formatChartValue(value), translate(cfg.label)]}
                />
                {chartMode === "cost" ? (
                  <>
                    <Area type="monotone" dataKey="reference" name="reference" stroke="#0d9488" strokeWidth={2} fill="url(#agentGradReferenceCost)" dot={{ r: 2 }} activeDot={{ r: 4 }} />
                    <Area type="monotone" dataKey="channel" name="channel" stroke="#f59e0b" strokeWidth={2} fill="url(#agentGradChannelCost)" dot={{ r: 2 }} activeDot={{ r: 4 }} />
                    {costSeries.hasUnknownCosts && <Area yAxisId="unknown" type="monotone" dataKey="unknownEstimate" name="unknownEstimate" stroke="#64748b" strokeDasharray="2 3" fill="none" dot={{ r: 2 }} />}
                    {costSeries.hasOriginalCosts && (
                      <>
                        <Area yAxisId="original" type="monotone" dataKey="originalReference" name="originalReference" stroke="#0d9488" strokeDasharray="4 3" fill="none" dot={{ r: 2 }} />
                        <Area yAxisId="original" type="monotone" dataKey="originalChannel" name="originalChannel" stroke="#f59e0b" strokeDasharray="4 3" fill="none" dot={{ r: 2 }} />
                      </>
                    )}
                  </>
                ) : (
                  <Area type="monotone" dataKey={chartMode} stroke={cfg.color} strokeWidth={2} fill={`url(#${cfg.gradId})`} dot={false} activeDot={{ r: 4 }} />
                )}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
        {chartMode === "cost" && hasChartData && (
          <div className="uc-topo-legend" style={{ marginTop: 0 }}>
            <span><i className="uc-lg-dot" style={{ background: "#0d9488" }} />{translate("Est. Cost")}</span>
            <span><i className="uc-lg-dot" style={{ background: "#f59e0b" }} />{translate("Channel Cost")}</span>
          </div>
        )}
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <GroupTable title="By tool" rows={summary.byTool} showIcon />
        <GroupTable title="By model" rows={summary.byModel} />
      </div>
    </div>
  );
}

/**
 * Grouped top-10 list shared by the tool and model views
 *
 * @param title Card title (translated through the dictionary)
 * @param keyLabel First-column header (tool / model)
 * @param rows Grouped row data
 * @param showIcon Whether to render a tool icon in the first column
 * @returns Grouped top list card
 */
function GroupTable({
  title,
  rows,
  showIcon = false,
}: {
  title: string;
  rows: GroupRow[];
  showIcon?: boolean;
}) {
  const top = (rows || []).slice(0, 10);
  if (!top.length) return null;
  const max = Math.max(...top.map((row) => row.tokens), 1);
  const barColors = [
    "linear-gradient(90deg, #0d9488, #2dd4bf)",
    "#6366f1",
    "#14b8a6",
    "#f59e0b",
    "#8b5cf6",
  ];
  return (
    <div className="uc-card" style={{ padding: "16px 18px" }}>
      <div className="uc-chart-head" style={{ marginBottom: 8 }}>
        <span className="uc-sec-title" style={{ marginBottom: 0 }}>
          <span className="material-symbols-outlined">{showIcon ? "handyman" : "memory"}</span>
          {translate(title)} · TOP 10
        </span>
      </div>
      <div>
        {top.map((row, index) => {
          const label = showIcon ? agentToolName(row.key) : row.key || "—";
          const icon = showIcon ? agentToolIcon(row.key) : null;
          return (
            <div key={row.key} className="uc-top-row">
              <span className="flex min-w-0 flex-1 items-center gap-2">
                {showIcon && <ToolIcon icon={icon} label={label} />}
                <span className="uc-top-name" title={label}>{label}</span>
              </span>
              <span className="uc-top-bar">
                <span style={{ width: `${(row.tokens / max) * 100}%`, background: barColors[index % barColors.length] }} />
              </span>
              <span className="uc-top-req uc-num">{fmt(row.requests)} {translate("req.")}</span>
              <span className="uc-top-tokens uc-num">{formatCompactNumber(row.tokens)}</span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/**
 * 工具图标：有图标用图片，无图标回退成首字母色块
 *
 * @param icon 图标路径，null 表示该工具无随包图标
 * @param label 展示名，用于取首字母与无障碍标签
 * @returns 固定 16px 见方的图标元素
 */
function ToolIcon({ icon, label }: { icon: string | null; label: string }) {
  if (icon) {
    return (
      <img
        src={icon}
        alt=""
        aria-hidden="true"
        width={16}
        height={16}
        className="size-4 shrink-0 rounded-sm object-contain"
      />
    );
  }
  return (
    <span
      aria-hidden="true"
      className="flex size-4 shrink-0 items-center justify-center rounded-sm text-[9px] font-semibold"
      style={{ background: "var(--uc-surface-3)", color: "var(--uc-muted)" }}
    >
      {label.slice(0, 1).toUpperCase()}
    </span>
  );
}
