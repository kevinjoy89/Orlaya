import { formatCompactNumber } from "@/shared/utils";
import { translate } from "@/i18n/runtime";
import { formatUsageCostRatio, formatUsageMoney, getCompleteUsageDiscount, usageEstimate, type UsageCostSummary } from "@/shared/utils/usageMoney";

/** 用量总览统计数据结构（字段由上游统计接口给出） */
interface OverviewStats {
  totalRequests?: number;
  totalPromptTokens?: number;
  totalCachedTokens?: number;
  totalCompletionTokens?: number;
  byProvider?: Record<string, any> | null;
  byModel?: Record<string, any> | null;
  [key: string]: unknown;
}

interface OverviewCardsProps {
  /** 用量总览统计 */
  stats: OverviewStats;
  /** Request-per-bucket series for the first KPI sparkline */
  sparkData?: number[];
  costSummary?: UsageCostSummary | null;
}

const fmt = (n: number): string => new Intl.NumberFormat().format(n || 0);
const formatAmounts = (amounts: UsageCostSummary["total"]["legacy"]) =>
  amounts.map((amount) => formatUsageMoney(amount, 4)).join(" · ") || "—";

// Shared by the gateway and local session overviews
export function Kpi({
  icon,
  iconClass,
  label,
  value,
  valueClass,
  title,
  sub,
  children,
}: {
  icon: string;
  iconClass: string;
  label: string;
  value: string;
  valueClass: string;
  title?: string;
  sub?: React.ReactNode;
  children?: React.ReactNode;
}) {
  return (
    <div className="uc-kpi">
      <div className="uc-kpi-head">
        <span className={`uc-kpi-chip ${iconClass}`}>
          <span className="material-symbols-outlined">{icon}</span>
        </span>
        <label className="uc-kpi-label">{label}</label>
      </div>
      <span className={`uc-kpi-value ${valueClass}`} title={title}>
        {value}
      </span>
      {sub && <span className="uc-kpi-sub">{sub}</span>}
      {children}
    </div>
  );
}

// Inline sparkline polyline for the first KPI cell (design: 请求总数下的走势)
function Spark({ data }: { data: number[] }) {
  const pts = data.length >= 2 ? data : [];
  if (pts.length < 2) return null;
  const max = Math.max(...pts, 1);
  const W = 100;
  const H = 26;
  const points = pts
    .map((v, i) => `${((W * i) / (pts.length - 1)).toFixed(1)},${(H - 2 - (H - 6) * (v / max)).toFixed(1)}`)
    .join(" ");
  return (
    <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="uc-spark" aria-hidden>
      <polyline
        points={points}
        fill="none"
        stroke="var(--uc-brand-500)"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        opacity=".85"
      />
    </svg>
  );
}

export default function OverviewCards({ stats, sparkData = [], costSummary }: OverviewCardsProps) {
  const totalTokens = (stats.totalPromptTokens || 0) + (stats.totalCompletionTokens || 0);
  const providerCount = stats.byProvider ? Object.keys(stats.byProvider).length : 0;
  const modelCount = stats.byModel ? Object.keys(stats.byModel).length : 0;
  const cacheHitRate =
    (stats.totalPromptTokens || 0) > 0
      ? ((stats.totalCachedTokens || 0) / (stats.totalPromptTokens || 1)) * 100
      : 0;
  const outputRatio =
    (stats.totalPromptTokens || 0) > 0
      ? ((stats.totalCompletionTokens || 0) / (stats.totalPromptTokens || 1)) * 100
      : 0;

  const costs = costSummary?.total;
  const ratio = formatUsageCostRatio(getCompleteUsageDiscount(costs));
  const channelCost = formatAmounts(costs?.channel ?? []);

  return (
    <div className="uc-card uc-kpi-band uc-kpi-band-gateway">
      <Kpi
        icon="account_tree"
        iconClass="c1"
        label={translate("Total Requests")}
        value={formatCompactNumber(stats.totalRequests)}
        title={fmt(stats.totalRequests)}
        valueClass="t-teal"
        sub={translate(`${providerCount} ${providerCount === 1 ? "provider" : "providers"} · ${modelCount} ${modelCount === 1 ? "model" : "models"}`)}
      >
        <Spark data={sparkData} />
      </Kpi>
      <Kpi
        icon="bar_chart"
        iconClass="c2"
        label={translate("Total Tokens")}
        value={formatCompactNumber(totalTokens)}
        title={fmt(totalTokens)}
        valueClass="t-indigo"
        sub={<>{translate("Input")} {formatCompactNumber(stats.totalPromptTokens)} · {translate("Output")} {formatCompactNumber(stats.totalCompletionTokens)}</>}
      />
      <Kpi
        icon="move_to_inbox"
        iconClass="c3"
        label={translate("Total Input Tokens")}
        value={formatCompactNumber(stats.totalPromptTokens)}
        title={fmt(stats.totalPromptTokens)}
        valueClass="t-blue"
        sub={translate("Includes cached tokens")}
      />
      <Kpi
        icon="donut_large"
        iconClass="c4"
        label={translate("Cached Tokens")}
        value={formatCompactNumber(stats.totalCachedTokens)}
        title={fmt(stats.totalCachedTokens)}
        valueClass="t-green"
        sub={
          <>
            <b>{cacheHitRate.toFixed(1)}%</b> {translate("hit rate")}
          </>
        }
      />
      <Kpi
        icon="outbox"
        iconClass="c4"
        label={translate("Output Tokens")}
        value={formatCompactNumber(stats.totalCompletionTokens)}
        title={fmt(stats.totalCompletionTokens)}
        valueClass="t-green"
        sub={
          <>
            {translate("Output / input ratio")} ≈ <b>{outputRatio.toFixed(1)}%</b>
          </>
        }
      />
      <Kpi
        icon="payments"
        iconClass="c5"
        label={translate("Est. Cost")}
        value={formatAmounts(usageEstimate(costSummary?.total))}
        title={`${translate("Est. Cost")}: ${formatAmounts(usageEstimate(costSummary?.total))}`}
        valueClass="t-amber"
        sub={
          <span className="uc-kpi-cost-line" title={`${translate("Channel Cost")} ${channelCost} · ${translate("Channel Cost Ratio")} ${ratio}`}>
            {translate("Channel Cost")} {channelCost} · <b>{ratio}</b>
          </span>
        }
      />
    </div>
  );
}
