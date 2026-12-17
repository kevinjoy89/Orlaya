import type { ReactNode } from "react";
import { formatCompactNumber } from "@/shared/utils/formatCompactNumber";
import { SelectMenu, type SelectMenuOption } from "./SelectMenu";
import {
  OVERVIEW_PERIODS,
  OVERVIEW_SOURCES,
  computeOverviewMetrics,
  formatCacheHitRate,
  isOverviewSource,
  type OverviewPeriod,
  type OverviewSource,
} from "./overview";
import type { UsageOverviewState } from "./overviewStore";
import {
  quickPanelText,
  type QuickPanelLocale,
  type QuickPanelStringKey,
} from "./strings";

const PERIOD_KEYS: Record<OverviewPeriod, QuickPanelStringKey> = {
  day: "overviewPeriod_day",
  week: "overviewPeriod_week",
  month: "overviewPeriod_month",
  year: "overviewPeriod_year",
  all: "overviewPeriod_all",
};

const SOURCE_KEYS: Record<OverviewSource, QuickPanelStringKey> = {
  gateway: "overviewSource_gateway",
  local: "overviewSource_local",
};

/** Slot anchors the page owner fills with the cost, trend, reminder and ranking sections */
export interface OverviewSlots {
  cost?: ReactNode;
  trend?: ReactNode;
  /** Quota reminders, rendered below the trend and above the ranking */
  reminders?: ReactNode;
  ranking?: ReactNode;
}

export interface OverviewPageProps {
  locale: QuickPanelLocale;
  state: UsageOverviewState;
  onSelectSource: (source: OverviewSource) => void;
  onSelectPeriod: (period: OverviewPeriod) => void;
  onRetry?: () => void;
  onOpenUsage?: () => void;
  slots?: OverviewSlots;
}

function formatExact(value: number): string {
  return new Intl.NumberFormat("en-US").format(value);
}

/**
 * Overview tab: period and source filters around the headline token total,
 * request and failure counts and cache hit rate for exactly one data source
 *
 * @param props Locale, overview state, selection callbacks and optional slots
 * @return The rendered overview page
 */
export function OverviewPage({
  locale,
  state,
  onSelectSource,
  onSelectPeriod,
  onRetry,
  onOpenUsage,
  slots,
}: OverviewPageProps) {
  const t = (key: QuickPanelStringKey) => quickPanelText(locale, key);
  const summary = state.summary && state.summarySource === state.source ? state.summary : null;
  const metrics = computeOverviewMetrics(summary, state.source, state.period);
  const sourceOptions: SelectMenuOption[] = OVERVIEW_SOURCES.map((source) => ({
    value: source,
    label: t(SOURCE_KEYS[source]),
  }));
  const loading = state.status === "loading" && !summary;
  const loadFailed = state.status === "error" && !summary;
  const isLocal = state.source === "local";

  return (
    <div
      className="qp-overview"
      data-testid="qp-overview"
      data-source={state.source}
      data-period={state.period}
      data-status={state.status}
    >
      <div className="qp-filters">
        <div className="qp-periods" role="group" aria-label={t("overviewPeriodLabel")}>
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
                {t(PERIOD_KEYS[period])}
              </button>
            );
          })}
        </div>
        <SelectMenu
          label={t("overviewSourceLabel")}
          value={state.source}
          options={sourceOptions}
          onChange={(next) => {
            if (isOverviewSource(next)) onSelectSource(next);
          }}
        />
      </div>

      {loading ? (
        <div className="qp-notice qp-overview-loading" data-testid="qp-overview-loading">
          <span className="qp-spinner" aria-hidden="true" />
          <p>{t("overviewLoading")}</p>
        </div>
      ) : loadFailed ? (
        <div className="qp-notice" data-testid="qp-overview-error">
          <h3>{t("overviewErrorTitle")}</h3>
          <p>{t("overviewErrorBody")}</p>
          <button type="button" className="qp-primary" onClick={() => onRetry?.()}>
            {t("overviewRetry")}
          </button>
        </div>
      ) : !metrics.hasData ? (
        <div className="qp-empty qp-overview-empty" data-testid="qp-overview-empty">
          <h3>{t("overviewEmptyTitle")}</h3>
          <p>{t("overviewEmptyBody")}</p>
          <button
            type="button"
            className="qp-link"
            data-testid="qp-overview-empty-usage"
            onClick={() => onOpenUsage?.()}
          >
            {t("openUsageAnalytics")} ↗
          </button>
        </div>
      ) : (
        <>
          {state.error ? (
            <div
              className="qp-note qp-note-warn"
              role="status"
              data-testid="qp-overview-refresh-failed"
            >
              {t("overviewRefreshFailed")}
            </div>
          ) : null}

          <div className="qp-hero-row">
            <div>
              <div
                className="qp-hero"
                data-testid="qp-overview-tokens"
                title={formatExact(metrics.tokens)}
              >
                {formatCompactNumber(metrics.tokens)}
              </div>
              <div className="qp-hero-label">{t("overviewTotalTokens")}</div>
            </div>
          </div>

          {/* Cost metrics slot, filled by the page owner */}
          {slots?.cost ? (
            <div className="qp-overview-slot" data-slot="cost">
              {slots.cost}
            </div>
          ) : null}

          <div className="qp-info" data-testid="qp-overview-info">
            <span>
              <b className="qp-info-count">{formatCompactNumber(metrics.requests)}</b>{" "}
              {t(isLocal ? "overviewRecords" : "overviewRequests")}
            </span>
            {isLocal ? null : (
              <>
                <span className="qp-dot" aria-hidden="true">
                  ·
                </span>
                <span
                  className={
                    metrics.errors === null
                      ? "qp-failure qp-failure-unknown"
                      : metrics.errors === 0
                        ? "qp-failure qp-failure-zero"
                        : "qp-failure qp-failure-alert"
                  }
                  data-testid="qp-overview-failures"
                >
                  {metrics.errors === null
                    ? "—"
                    : `${formatCompactNumber(metrics.errors)} ${t("overviewFailed")}`}
                </span>
              </>
            )}
            <span className="qp-dot" aria-hidden="true">
              ·
            </span>
            <span data-testid="qp-overview-cache">
              {t("overviewCacheHit")} <b>{formatCacheHitRate(metrics.cacheHitRate)}</b>
            </span>
          </div>

          <div className="qp-breakdown" data-testid="qp-overview-breakdown">
            <span>
              {t("overviewInput")} <b title={formatExact(metrics.input)}>{formatCompactNumber(metrics.input)}</b>
            </span>
            <span>
              {t("overviewOutput")} <b title={formatExact(metrics.output)}>{formatCompactNumber(metrics.output)}</b>
            </span>
            <span>
              {t("overviewCached")} <b title={formatExact(metrics.cached)}>{formatCompactNumber(metrics.cached)}</b>
            </span>
          </div>

          {/* Trend, reminder and ranking slots, filled by the page owner */}
          {slots?.trend ? (
            <div className="qp-overview-slot" data-slot="trend">
              {slots.trend}
            </div>
          ) : null}
          {slots?.reminders ? (
            <div className="qp-overview-slot" data-slot="reminders">
              {slots.reminders}
            </div>
          ) : null}
          {slots?.ranking ? (
            <div className="qp-overview-slot" data-slot="ranking">
              {slots.ranking}
            </div>
          ) : null}

          {/* The ranking component carries its own analytics link, so the page
              level entry only renders when no ranking slot is supplied */}
          {slots?.ranking ? null : (
            <div className="qp-overview-actions">
              <button
                type="button"
                className="qp-link"
                data-testid="qp-open-usage"
                onClick={() => onOpenUsage?.()}
              >
                {t("openUsageAnalytics")} ↗
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default OverviewPage;
