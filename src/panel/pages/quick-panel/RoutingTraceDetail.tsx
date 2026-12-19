// Expanded routing process of one gateway request.
//
// The block only renders the attempts the gateway recorded for that request:
// no attempt row is synthesized, and a request without a trace renders nothing
// so the caller keeps its plain summary row.
import type { QuickPanelLocale } from "./strings";
import {
  routingAttemptOutcomeLabel,
  routingTraceText,
  type RoutingTraceStringKey,
} from "./routingTraceStrings";
import { formatDuration } from "./routingFormat";
import { formatTraceTokens } from "./routingTraceFormat";
import type { RoutingAttempt, RoutingRequestTrace } from "@/shared/quickPanel/routing";
import "./routingTrace.css";

export interface RoutingTraceDetailProps {
  locale: QuickPanelLocale;
  trace: RoutingRequestTrace | null;
}

function AttemptRow({
  attempt,
  locale,
  t,
}: {
  attempt: RoutingAttempt;
  locale: QuickPanelLocale;
  t: (key: RoutingTraceStringKey, vars?: Record<string, string | number>) => string;
}) {
  const outcome = routingAttemptOutcomeLabel(locale, attempt.outcome);
  return (
    <li
      className="qp-routing-trace-attempt"
      data-attempt-index={attempt.index}
      data-outcome={attempt.outcome}
      data-total-tokens={attempt.totalTokens}
      aria-label={t("attemptRowLabel", { index: attempt.index })}
    >
      <em className="qp-routing-trace-index">{attempt.index}</em>
      <span className="qp-routing-trace-model" title={attempt.model}>
        {attempt.model}
      </span>
      <span className="qp-routing-trace-provider">{attempt.provider}</span>
      <span className="qp-routing-trace-account">{attempt.account}</span>
      <span
        className={`qp-routing-trace-outcome ${
          attempt.outcome === "success" ? "qp-good" : "qp-bad"
        }`}
      >
        {outcome}
      </span>
      <small className="qp-routing-trace-attempt-tokens">
        {formatTraceTokens(attempt.totalTokens)}
      </small>
      <small className="qp-routing-trace-duration">{formatDuration(attempt.durationMs)}</small>
    </li>
  );
}

/**
 * Presentational attempt sequence of one request.
 *
 * @param props Active locale and the recorded trace, or null when none exists
 * @return The padded rounded block, or nothing when the request has no trace
 */
export function RoutingTraceDetail({ locale, trace }: RoutingTraceDetailProps) {
  if (!trace) return null;
  const t = (key: RoutingTraceStringKey, vars?: Record<string, string | number>) =>
    routingTraceText(locale, key, vars);
  const failed = trace.finalStatus === "error";

  return (
    <section
      className="qp-routing-trace"
      data-testid="routing-trace"
      data-final-status={trace.finalStatus ?? "pending"}
      data-request-id={trace.requestId}
    >
      <div className="qp-routing-trace-summary">
        <span className={`qp-routing-trace-status ${failed ? "qp-bad" : "qp-good"}`}>
          {failed ? t("finalError") : t("finalSuccess")}
        </span>
        <span className="qp-routing-trace-metric" data-testid="routing-trace-fallbacks">
          {trace.fallbackCount > 0
            ? t("fallbackCount", { count: trace.fallbackCount })
            : t("noFallback")}
        </span>
        <span className="qp-routing-trace-metric">
          {t("totalDuration")} <b>{formatDuration(trace.totalDurationMs)}</b>
        </span>
        <span className="qp-routing-trace-metric">
          {t("availableTokens")} <b>{formatTraceTokens(trace.availableTokens)}</b>
        </span>
      </div>
      <ol className="qp-routing-trace-attempts" data-testid="routing-trace-attempts">
        {trace.attempts.map((attempt) => (
          <AttemptRow key={attempt.index} attempt={attempt} locale={locale} t={t} />
        ))}
      </ol>
    </section>
  );
}

export default RoutingTraceDetail;
