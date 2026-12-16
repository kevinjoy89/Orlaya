// Presentational usage tab: composition, metric switch, trend bars and ranking.
//
// Every section keeps the filters visible, so an empty or failed load still
// lets the user switch period, source, metric and dimension.
import { formatCompactNumber } from "@/shared/utils/formatCompactNumber";
import { SelectMenu, type SelectMenuOption } from "../SelectMenu";
import { OVERVIEW_PERIODS, type OverviewPeriod, type OverviewSource } from "../overview";
import { quickPanelText } from "../strings";
import type { QuickPanelLocale } from "../strings";
import {
  usageDimensionsFor,
  usageMetricsFor,
  type QuickPanelUsageSnapshot,
  type UsageCurrency,
  type UsageDimension,
  type UsageMetric,
} from "./usageModel";
import { rankingShare, sortRankingRows } from "./usageRanking";
import { buildTrendBars } from "./usageTrend";
import type { UsageState } from "./usageStore";
import { usageText, type UsageStringKey } from "./usageStrings";

const METRIC_KEYS: Record<UsageMetric, UsageStringKey> = {
  tokens: "metric_tokens",
  cost: "metric_cost",
  requests: "metric_requests",
};

const LOCAL_METRIC_KEYS: Record<UsageMetric, UsageStringKey> = {
  ...METRIC_KEYS,
  requests: "metric_records",
};

const DIMENSION_KEYS: Record<UsageDimension, UsageStringKey> = {
  model: "dimension_model",
  provider: "dimension_provider",
  tool: "dimension_tool",
};

const PERIOD_KEYS: Record<OverviewPeriod, "overviewPeriod_day" | "overviewPeriod_week" | "overviewPeriod_month" | "overviewPeriod_year" | "overviewPeriod_all"> = {
  day: "overviewPeriod_day",
  week: "overviewPeriod_week",
  month: "overviewPeriod_month",
  year: "overviewPeriod_year",
  all: "overviewPeriod_all",
};

const SOURCE_KEYS: Record<OverviewSource, "overviewSource_gateway" | "overviewSource_local"> = {
  gateway: "overviewSource_gateway",
  local: "overviewSource_local",
};

export interface UsageViewProps {
  locale: QuickPanelLocale;
  state: UsageState;
  onSelectSource: (source: OverviewSource) => void;
  onSelectPeriod: (period: OverviewPeriod) => void;
  onSelectMetric: (metric: UsageMetric) => void;
  onSelectDimension: (dimension: UsageDimension) => void;
  onRetry: () => void;
  onOpenAnalytics: () => void;
}

function formatMoney(amount: number, currency: UsageCurrency): string {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency,
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(amount);
}

function formatExact(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

function formatShare(share: number | null): string {
  return share === null ? "—" : `${Math.round(share * 100)}%`;
}

function metricValue(
  row: { tokens: number; requests: number; cost: { amount: number; currency: UsageCurrency } | null },
  metric: UsageMetric,
): string {
  if (metric === "cost") return row.cost ? formatMoney(row.cost.amount, row.cost.currency) : "—";
  if (metric === "requests") return formatExact(row.requests);
  return formatCompactNumber(row.tokens);
}

/**
 * Usage tab: composition metrics, the metric switch, the trend bars and the
 * ranking of the selected dimension.
 *
 * @param props Locale, usage state, selection callbacks and main-window handoff
 * @return The rendered usage page
 */
export function UsageView({
  locale,
  state,
  onSelectSource,
  onSelectPeriod,
  onSelectMetric,
  onSelectDimension,
  onRetry,
  onOpenAnalytics,
}: UsageViewProps) {
  const t = (key: UsageStringKey) => usageText(locale, key);
  const qp = (key: "overviewPeriodLabel" | "overviewSourceLabel") => quickPanelText(locale, key);
  const snapshot = state.snapshot;
  const loading = state.status === "loading" && !snapshot;
  const loadFailed = state.status === "error" && !snapshot;
  const isLocal = state.source === "local";
  const metrics = usageMetricsFor(state.source);
  const dimensions = usageDimensionsFor(state.source);
  const sourceOptions: SelectMenuOption[] = (["gateway", "local"] as OverviewSource[]).map((source) => ({
    value: source,
    label: quickPanelText(locale, SOURCE_KEYS[source]),
  }));

  const totals = snapshot?.totals;
  const hasData = Boolean(totals && (totals.requests > 0 || totals.tokens > 0 || totals.cost));
  const cacheHitRate = totals && totals.input > 0 ? (totals.cached / totals.input) * 100 : null;
  const bars = snapshot ? buildTrendBars(snapshot.buckets, state.metric) : [];
  const rows = snapshot ? sortRankingRows(snapshot.rankings[state.dimension] ?? [], state.metric) : [];
  const shares = rankingShare(rows, state.metric);

  return (
    <div
      className="qp-usage"
      data-testid="qp-usage"
      data-source={state.source}
      data-period={state.period}
      data-metric={state.metric}
      data-dimension={state.dimension}
      data-status={state.status}
    >
      <div className="qp-filters">
        <div className="qp-periods" role="group" aria-label={qp("overviewPeriodLabel")}>
          {OVERVIEW_PERIODS.map((period) => {
            const active = period === state.period;
            return (
              <button
                key={period}
                type="button"
                className={active ? "qp-period qp-period-active" : "qp-period"}
                aria-pressed={active}
                data-period={period}
                onClick={() => onSelectPeriod(period)}
              >
                {quickPanelText(locale, PERIOD_KEYS[period])}
              </button>
            );
          })}
        </div>
        <SelectMenu
          label={qp("overviewSourceLabel")}
          value={state.source}
          options={sourceOptions}
          onChange={(next) => {
            if (next === "gateway" || next === "local") onSelectSource(next);
          }}
        />
      </div>

      {loading ? (
        <div className="qp-notice" data-testid="qp-usage-loading">
          <span className="qp-spinner" aria-hidden="true" />
          <p>{t("loading")}</p>
        </div>
      ) : loadFailed ? (
        <div className="qp-notice" data-testid="qp-usage-error">
          <h3>{t("errorTitle")}</h3>
          <p>{t("errorBody")}</p>
          <button type="button" className="qp-primary" onClick={onRetry}>
            {t("retry")}
          </button>
        </div>
      ) : !hasData ? (
        <div className="qp-empty" data-testid="qp-usage-empty">
          <h3>{t("emptyTitle")}</h3>
          <p>{t("emptyBody")}</p>
          <button type="button" className="qp-link" onClick={onOpenAnalytics}>
            {t("openAnalytics")} ↗
          </button>
        </div>
      ) : (
        <>
          {state.error ? (
            <div className="qp-note qp-note-warn" role="status" data-testid="qp-usage-refresh-failed">
              {t("refreshFailed")}
            </div>
          ) : null}

          <div className="qp-usage-hero" data-testid="qp-usage-composition">
            <div>
              <div className="qp-hero" title={formatExact(totals!.tokens)}>
                {formatCompactNumber(totals!.tokens)}
              </div>
              <div className="qp-hero-label">{t("totalTokens")}</div>
            </div>
            <div className="qp-usage-cost">
              {totals!.cost ? (
                <span data-testid="qp-usage-cost" data-unknown="false">
                  {formatMoney(totals!.cost.amount, totals!.cost.currency)}
                </span>
              ) : (
                <span data-testid="qp-usage-cost" data-unknown="true">
                  {t("costUnknown")}
                </span>
              )}
              <small>{t("referenceCost")}</small>
            </div>
          </div>

          <div className="qp-breakdown" data-testid="qp-usage-breakdown">
            <span>
              {t("input")} <b title={formatExact(totals!.input)}>{formatCompactNumber(totals!.input)}</b>
            </span>
            <span>
              {t("output")} <b title={formatExact(totals!.output)}>{formatCompactNumber(totals!.output)}</b>
            </span>
            <span>
              {t("cached")} <b title={formatExact(totals!.cached)}>{formatCompactNumber(totals!.cached)}</b>
            </span>
            <span>
              {t("cacheHit")} <b>{cacheHitRate === null ? "—" : `${cacheHitRate.toFixed(1)}%`}</b>
            </span>
            <span>
              <b>{formatCompactNumber(totals!.requests)}</b>{" "}
              {t(isLocal ? "records" : "requests")}
            </span>
          </div>

          <div className="qp-usage-metric" role="group" aria-label={t("metricLabel")}>
            {metrics.map((metric) => {
              const active = metric === state.metric;
              return (
                <button
                  key={metric}
                  type="button"
                  className={active ? "qp-period qp-period-active" : "qp-period"}
                  aria-pressed={active}
                  data-metric-option={metric}
                  onClick={() => onSelectMetric(metric)}
                >
                  {t((isLocal ? LOCAL_METRIC_KEYS : METRIC_KEYS)[metric])}
                </button>
              );
            })}
          </div>

          <section className="qp-usage-section" data-testid="qp-usage-trend" aria-label={t("trendTitle")}>
            <h3 className="qp-usage-title">{t("trendTitle")}</h3>
            <div className={snapshot!.bucketKind === "hour" ? "qp-trend qp-trend-hour" : "qp-trend"}>
              {bars.map((bar) => {
                const empty = bar.value === null || bar.value === 0;
                return (
                  <i
                    key={bar.key}
                    className={empty ? "qp-bar qp-bar-empty" : "qp-bar"}
                    data-bucket={bar.key}
                    data-value={bar.value === null ? "unknown" : bar.value}
                    data-empty={empty ? "true" : "false"}
                    style={{ height: `${Math.max(empty ? 0 : 4, Math.round(bar.ratio * 100))}%` }}
                    title={`${bar.label} · ${bar.value === null ? "—" : formatExact(bar.value)}`}
                  >
                    <span className="qp-bar-label">{bar.label}</span>
                  </i>
                );
              })}
            </div>
          </section>

          <section className="qp-usage-section" data-testid="qp-usage-ranking" aria-label={t("rankingTitle")}>
            <div className="qp-usage-heading">
              <h3 className="qp-usage-title">{t("rankingTitle")}</h3>
              <div className="qp-usage-dimensions" role="group" aria-label={t("dimensionLabel")}>
                {dimensions.map((dimension) => {
                  const active = dimension === state.dimension;
                  return (
                    <button
                      key={dimension}
                      type="button"
                      className={active ? "qp-period qp-period-active" : "qp-period"}
                      aria-pressed={active}
                      data-dimension-option={dimension}
                      onClick={() => onSelectDimension(dimension)}
                    >
                      {t(DIMENSION_KEYS[dimension])}
                    </button>
                  );
                })}
              </div>
            </div>
            {rows.length === 0 ? (
              <p className="qp-usage-empty-rank">{t("rankingEmpty")}</p>
            ) : (
              <div className="qp-ranks">
                {rows.map((row, index) => {
                  const unknown = state.metric === "cost" && !row.cost;
                  return (
                    <div
                      className="qp-rank"
                      key={row.key}
                      data-rank-key={row.key}
                      data-rank-index={index}
                      data-unknown={unknown ? "true" : "false"}
                    >
                      <span className="qp-rank-name" title={row.label}>
                        <i className="qp-rank-dot" data-rank={index % 4} aria-hidden="true" />
                        {row.label}
                      </span>
                      <span className="qp-rank-bar" aria-hidden="true">
                        <i style={{ width: `${Math.round((shares[index] ?? 0) * 100)}%` }} />
                      </span>
                      <b>{formatShare(shares[index] ?? null)}</b>
                      <small>{metricValue(row, state.metric)}</small>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          <div className="qp-overview-actions">
            <button type="button" className="qp-link" data-testid="qp-usage-analytics" onClick={onOpenAnalytics}>
              {t("openAnalytics")} ↗
            </button>
          </div>
        </>
      )}
    </div>
  );
}

export default UsageView;
