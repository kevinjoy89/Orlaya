import type { ReactNode } from "react";
import type { QuickPanelLocale } from "./strings";
import { quickPanelText } from "./strings";
import { routingPeriodLabel, routingText, type RoutingStringKey } from "./routingStrings";
import {
  formatDuration,
  formatRelativeTime,
  formatSuccessRate,
  formatTokenCount,
} from "./routingFormat";
import type { RoutingFeedStatus } from "./routingFeed";
import type {
  QuickPanelRoutingSnapshot,
  RoutingActiveRequest,
  RoutingRecentRequest,
} from "@/shared/quickPanel/routing";

export interface RoutingViewProps {
  locale: QuickPanelLocale;
  connection: RoutingFeedStatus;
  snapshot: QuickPanelRoutingSnapshot | null;
  copied?: boolean;
  now?: number;
  onCopy?: () => void;
  onRetry?: () => void;
  onOpenDetails?: () => void;
  /** Extension slot for the per-attempt trace expansion. */
  renderRequestDetail?: (request: RoutingRecentRequest) => ReactNode;
}

function HostLabel({ snapshot }: { snapshot: QuickPanelRoutingSnapshot }) {
  const host = snapshot.gateway.apiBaseUrl.replace(/^https?:\/\//, "").replace(/\/v1\/?$/, "");
  return <span className="qp-routing-host">{host}</span>;
}

function recentRowText(
  request: RoutingRecentRequest,
  locale: QuickPanelLocale,
  now: number,
  t: (key: RoutingStringKey, vars?: Record<string, string | number>) => string,
) {
  const statusKey: RoutingStringKey = request.status === "error" ? "statusError" : "statusSuccess";
  return (
    <>
      <div className="qp-routing-row-top">
        <b className="qp-routing-model">{request.model}</b>
        <span className={`qp-routing-status ${request.status === "error" ? "qp-bad" : "qp-good"}`}>
          {t(statusKey)}
        </span>
      </div>
      <div className="qp-routing-row-meta">
        <span className="qp-routing-muted">
          {request.provider} · {formatRelativeTime(request.timestamp, now, locale)}
        </span>
        <span className="qp-routing-muted">
          {formatDuration(request.durationMs)} · {formatTokenCount(request.totalTokens)}
        </span>
      </div>
    </>
  );
}

/**
 * Expandable recent row. A row opens only when the request carries a recorded
 * attempt trace, so a request without trace information keeps a plain summary
 * and no attempt sequence is ever invented.
 *
 * @param props Row content and trace detail renderer
 * @return The summary or detail element placed inside a request card
 */
function RecentRow({
  request,
  locale,
  now,
  t,
  renderRequestDetail,
}: {
  request: RoutingRecentRequest;
  locale: QuickPanelLocale;
  now: number;
  t: (key: RoutingStringKey, vars?: Record<string, string | number>) => string;
  renderRequestDetail?: (request: RoutingRecentRequest) => ReactNode;
}) {
  const detail = request.trace && renderRequestDetail ? renderRequestDetail(request) : null;
  if (!detail) {
    return (
      <div className="qp-routing-row" data-testid="routing-row">
        {recentRowText(request, locale, now, t)}
      </div>
    );
  }
  return (
    <details className="qp-routing-details">
      <summary className="qp-routing-summary-row">
        {recentRowText(request, locale, now, t)}
      </summary>
      <div className="qp-routing-detail-slot">{detail}</div>
    </details>
  );
}

function ActiveRow({ item }: { item: RoutingActiveRequest }) {
  return (
    <li className="qp-routing-active-item">
      <span className="qp-routing-model">{item.model}</span>
      <span className="qp-routing-muted">{item.provider}</span>
      <span className="qp-routing-account">{item.account}</span>
      <span className="qp-routing-count">×{item.count}</span>
    </li>
  );
}

/**
 * Presentational routing page: gateway address and copy action, period
 * statistics, in-flight requests and the latest ten trimmed requests.
 */
export function RoutingView({
  locale,
  connection,
  snapshot,
  copied = false,
  now,
  onCopy,
  onRetry,
  onOpenDetails,
  renderRequestDetail,
}: RoutingViewProps) {
  const t = (key: RoutingStringKey, vars?: Record<string, string | number>) => routingText(locale, key, vars);

  if (connection === "locked") {
    return (
      <div className="qp-routing" data-testid="qp-routing" data-connection="locked">
        <div className="qp-notice qp-routing-locked" data-testid="routing-locked">
          <h3>{quickPanelText(locale, "lockedTitle")}</h3>
          <p>{quickPanelText(locale, "lockedBody")}</p>
        </div>
      </div>
    );
  }

  if (!snapshot) {
    if (connection === "offline") {
      return (
        <div className="qp-routing" data-testid="qp-routing" data-connection="offline">
          <div className="qp-notice qp-routing-offline" data-testid="routing-offline">
            <h3>{t("offlineTitle")}</h3>
            <p>{t("offlineBody")}</p>
            <button type="button" className="qp-primary" data-testid="routing-retry" onClick={() => onRetry?.()}>
              {t("retry")}
            </button>
          </div>
        </div>
      );
    }
    return (
      <div className="qp-routing" data-testid="qp-routing" data-connection={connection}>
        <div className="qp-notice qp-notice-loading" data-testid="routing-loading">
          <span className="qp-spinner" aria-hidden="true" />
          <p>{t("loading")}</p>
        </div>
      </div>
    );
  }

  const nowMs = now ?? Date.now();
  const { period, inFlight, recent, gateway } = snapshot;
  const showBanner = connection === "reconnecting" || connection === "offline";

  return (
    <div className="qp-routing" data-testid="qp-routing" data-connection={connection}>
      {showBanner ? (
        <div className="qp-routing-banner" role="status" data-testid="routing-reconnecting">
          {t("reconnecting")}
        </div>
      ) : null}

      <section className="qp-routing-endpoint" aria-label={t("apiAddressLabel")}>
        <div className="qp-routing-address">
          <HostLabel snapshot={snapshot} />
          <code className="qp-routing-url" data-testid="routing-api-url">
            {gateway.apiBaseUrl}
          </code>
        </div>
        <button
          type="button"
          className="qp-routing-copy"
          data-testid="routing-copy"
          aria-label={copied ? t("copied") : t("copyAddress")}
          onClick={() => onCopy?.()}
        >
          {copied ? t("copied") : t("copyAddress")}
        </button>
      </section>
      <p className="qp-routing-hint" data-testid="routing-copy-hint">
        {t("copyHint")}
      </p>

      <div className="qp-routing-stats" data-testid="routing-summary">
        <span className="qp-routing-period" data-testid="routing-period">
          {routingPeriodLabel(locale, period.period, period.mode)}
        </span>
        <span className="qp-routing-stat">
          {t("inFlight")} <b data-testid="routing-inflight">{inFlight.total}</b>
        </span>
        <span className={period.totalCount > 0 ? "qp-routing-stat qp-good" : "qp-routing-stat qp-muted"}>
          {t("successRate")} <b data-testid="routing-success-rate">{formatSuccessRate(period.successRate)}</b>
        </span>
        <span
          data-testid="routing-failures"
          className={period.failureCount > 0 ? "qp-routing-stat qp-bad" : "qp-routing-stat qp-muted"}
        >
          {t("failures", { count: period.failureCount })}
        </span>
      </div>

      {inFlight.total > 0 ? (
        <section className="qp-routing-active" data-testid="routing-active">
          <h4 className="qp-routing-section-title">{t("activeTitle")}</h4>
          <ul className="qp-routing-active-list">
            {inFlight.requests.map((item, index) => (
              <ActiveRow key={`${item.model}|${item.provider}|${item.account}|${index}`} item={item} />
            ))}
          </ul>
        </section>
      ) : null}

      <section className="qp-routing-recent" data-testid="routing-recent">
        <header className="qp-routing-section-header">
          <div>
            <h4 className="qp-routing-section-title">{t("recentTitle")}</h4>
            <small className="qp-routing-muted">{t("recentHint")}</small>
          </div>
          <button
            type="button"
            className="qp-link qp-routing-open-details"
            data-testid="routing-open-details"
            onClick={() => onOpenDetails?.()}
          >
            {t("openDetails")} ↗
          </button>
        </header>

        {recent.length === 0 ? (
          <div className="qp-routing-empty" data-testid="routing-empty">
            <h5>{t("zeroTrafficTitle")}</h5>
            <p>{t("zeroTrafficBody")}</p>
          </div>
        ) : (
          <ol className="qp-routing-list">
            {recent.map((request) => (
              <li
                key={request.id}
                className="qp-routing-card"
                data-testid="routing-card"
                data-trace-id={request.traceId ?? ""}
                data-request-id={request.id}
              >
                <RecentRow
                  request={request}
                  locale={locale}
                  now={nowMs}
                  t={t}
                  renderRequestDetail={renderRequestDetail}
                />
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

export default RoutingView;
