// Panel-side anomaly hints for the quick panel.
//
// One component renders every hint the issue asks for, in severity order, and
// each hint carries exactly one entry that actually recovers it. The entries
// are the panel's existing hand-offs: the main window, the quota page and the
// manual refresh. The component is presentational so the ordering and the
// one-entry-per-hint rule can be asserted without a DOM.
import type { QuickPanelLocale } from "../strings";
import { formatQuotaPercent } from "../quota/model";
import type { QuickPanelStatus } from "../session";
import { alertText, type AlertStringKey } from "./alertStrings";
import {
  computeAlertLevels,
  escalatedKinds,
  type AlertInputs,
  type AlertKind,
  type QuotaAlertInput,
  type RoutingAlertInput,
} from "./levels";

export interface AlertHintsInput {
  locale: QuickPanelLocale;
  sessionStatus: QuickPanelStatus;
  refreshError: boolean;
  routing: RoutingAlertInput;
  quota: QuotaAlertInput & { worstPercent: number | null };
  /** Open the main window at the dashboard */
  onOpenMain: () => void;
  /** Open the quick panel quota page */
  onOpenQuota: () => void;
  /** Refresh the panel data by hand */
  onRefresh: () => void;
}

interface HintView {
  kind: AlertKind;
  tone: "warn" | "bad";
  title: string;
  body: string;
  action: string;
  /** Which entry recovers this hint */
  target: "main" | "quota" | "refresh";
}

// Severity order for display: a lost session outranks everything, then the
// quota the user was watching, then the traffic, then the panel's own refresh
const HINT_ORDER: AlertKind[] = ["auth", "gateway", "quota", "routing", "refresh"];

const QUOTA_TITLE: Record<string, AlertStringKey> = {
  attention: "quotaAttentionTitle",
  auth: "quotaAuthTitle",
  tight: "quotaTightTitle",
  depleted: "quotaDepletedTitle",
};

function buildHint(
  kind: AlertKind,
  input: AlertHintsInput,
  t: (key: AlertStringKey, vars?: Record<string, string | number>) => string,
): HintView | null {
  switch (kind) {
    case "auth":
      return {
        kind,
        tone: "bad",
        title: t("authTitle"),
        body: t("authBody"),
        action: t("authAction"),
        target: "main",
      };
    case "gateway":
      return {
        kind,
        tone: "bad",
        title: t("gatewayTitle"),
        body: t("gatewayBody"),
        action: t("gatewayAction"),
        target: "main",
      };
    case "quota": {
      const titleKey = QUOTA_TITLE[input.quota.worstLevel];
      if (!titleKey) return null;
      // A quota that needs authorization has no comparable percentage, so the
      // body falls back to the explicit unknown wording instead of a fake 0%
      const body =
        input.quota.worstPercent === null
          ? t("quotaBodyUnknown")
          : t("quotaBody", { percent: formatQuotaPercent(input.quota.worstPercent) });
      const needsAuth = input.quota.worstLevel === "auth";
      return {
        kind,
        tone: input.quota.worstLevel === "attention" ? "warn" : "bad",
        title: t(titleKey),
        body,
        action: needsAuth ? t("quotaAuthAction") : t("quotaAction"),
        target: needsAuth ? "main" : "quota",
      };
    }
    case "routing":
      return {
        kind,
        tone: "warn",
        title: t("routingTitle", { count: input.routing.consecutiveFailures }),
        body: t("routingBody"),
        action: t("routingAction"),
        target: "main",
      };
    case "refresh":
      return {
        kind,
        tone: "warn",
        title: t("refreshTitle"),
        body: t("refreshBody"),
        action: t("refreshAction"),
        target: "refresh",
      };
    default:
      return null;
  }
}

/**
 * Render the anomaly hints for the current panel observation.
 *
 * @param input Session status, refresh outcome, routing counters, quota level and the hand-offs
 * @return The hint list markup, or an empty render when nothing needs attention
 */
export function AlertHints(input: AlertHintsInput) {
  const { locale } = input;
  const t = (key: AlertStringKey, vars?: Record<string, string | number>) =>
    alertText(locale, key, vars);
  const levels: AlertInputs = {
    sessionStatus: input.sessionStatus,
    refreshError: input.refreshError,
    routing: input.routing,
    quota: input.quota,
  };
  const observed = computeAlertLevels(levels);
  // Only the kinds above their baseline render a hint; the routing counters
  // also decide whether a failure summary is worth showing at all
  const active = escalatedKinds(
    { gateway: "ok", auth: "ok", refresh: "ok", routing: "healthy", quota: "normal" },
    observed,
  );
  const hints = HINT_ORDER.filter(
    (kind) => active.includes(kind) && !(kind === "quota" && input.quota.worstLevel === "depleted"),
  )
    .map((kind) => buildHint(kind, input, t))
    .filter((hint): hint is HintView => hint !== null);

  if (hints.length === 0) return null;

  return (
    <div className="qp-alerts" data-testid="qp-alerts">
      {hints.map((hint) => (
        <div
          key={hint.kind}
          className={`qp-alert qp-alert-${hint.tone}`}
          data-alert-kind={hint.kind}
          role="status"
        >
          <div className="qp-alert-text">
            <b className="qp-alert-title">{hint.title}</b>
            <span className="qp-alert-body">{hint.body}</span>
          </div>
          <button
            type="button"
            className="qp-alert-action qp-link"
            data-alert-action={hint.kind}
            onClick={() => {
              if (hint.target === "quota") input.onOpenQuota();
              else if (hint.target === "refresh") input.onRefresh();
              else input.onOpenMain();
            }}
          >
            {hint.action} ↗
          </button>
        </div>
      ))}
    </div>
  );
}

export default AlertHints;
