// Cost figures for the quick panel.
//
// The overview shows the reference cost headline; the usage page shows the
// channel cost, the channel discount and how many records the discount could
// compare. Both variants read one normalized cost summary, so a missing price
// stays unknown instead of becoming a zero amount.
import type { QuickPanelLocale } from "../strings";
import { costText } from "./costStrings";
import type { UsageCostState } from "./costStore";
import { buildQuickPanelCostMetrics, type CostAmountState } from "./costModel";
import { formatUsageCostRatio, formatUsageMoney } from "@/shared/utils/usageMoney";
import "./cost.css";

export type CostSectionVariant = "overview" | "usage";

export interface CostSectionProps {
  locale: QuickPanelLocale;
  variant: CostSectionVariant;
  state: UsageCostState;
}

function displayAmounts(
  amounts: ReturnType<typeof buildQuickPanelCostMetrics>["reference"],
  fallback: string,
): string {
  if (amounts.length === 0) return fallback;
  return amounts.map((money) => formatUsageMoney(money, 2)).join(" · ");
}

function stateLabel(
  locale: QuickPanelLocale,
  state: CostAmountState,
  kind: "reference" | "channel",
): string {
  if (state === "free") return costText(locale, "confirmedFree");
  return costText(locale, kind === "reference" ? "noReferencePrice" : "cannotEstimate");
}

/**
 * Render the reference and channel cost figures of one selection.
 *
 * @param props Active locale, which variant to show and the cost store state
 * @return The rendered cost section
 */
export function CostSection({ locale, variant, state }: CostSectionProps) {
  const t = (key: Parameters<typeof costText>[1]) => costText(locale, key);
  const metrics = buildQuickPanelCostMetrics(state.summary);
  const loading = state.status === "loading" && !state.summary;
  const failed = state.status === "error" && !state.summary;
  const dataState = loading ? "loading" : failed ? "error" : metrics.totalRequests === 0 ? "empty" : "ready";

  if (loading || failed) {
    return (
      <section className={`qp-cost qp-cost-${variant}`} data-testid="qp-cost" data-state={dataState}>
        {loading ? (
          <div className="qp-cost-notice">
            <span className="qp-spinner" aria-hidden="true" />
            <p>{t("loading")}</p>
          </div>
        ) : (
          <div className="qp-cost-notice">
            <h3>{t("errorTitle")}</h3>
          </div>
        )}
      </section>
    );
  }

  if (dataState === "empty") {
    return (
      <section className={`qp-cost qp-cost-${variant}`} data-testid="qp-cost" data-state={dataState}>
        <p className="qp-cost-empty">{t("noCostData")}</p>
      </section>
    );
  }

  const referenceText =
    metrics.referenceState === "known"
      ? displayAmounts(metrics.reference, t("noReferencePrice"))
      : stateLabel(locale, metrics.referenceState, "reference");
  const channelText =
    metrics.channelState === "known"
      ? displayAmounts(metrics.channel, t("cannotEstimate"))
      : stateLabel(locale, metrics.channelState, "channel");
  const foreignCurrency = [...metrics.reference, ...metrics.channel].some(
    (money) => money.currency !== null && money.currency !== metrics.currency,
  );
  const hints = [
    foreignCurrency ? t("originalCurrencyHint") : null,
    metrics.legacyRequests > 0 ? t("legacyHint") : null,
  ].filter(Boolean);

  return (
    <section className={`qp-cost qp-cost-${variant}`} data-testid="qp-cost" data-state={dataState}>
      {/* The usage hero already shows the reference cost, so this variant only
          adds the channel figures and never repeats the headline */}
      {variant === "overview" ? (
        <div className="qp-cost-main">
          <div className="qp-cost-figure" data-testid="qp-cost-reference" data-kind={metrics.referenceState}>
            {referenceText}
          </div>
          <div className="qp-cost-label">{t("referenceCost")}</div>
        </div>
      ) : null}

      {variant === "usage" ? (
        <div className="qp-cost-details">
          <div className="qp-cost-cell">
            <span className="qp-cost-label">{t("channelCost")}</span>
            <b data-testid="qp-cost-channel" data-kind={metrics.channelState}>
              {channelText}
            </b>
          </div>
          <div className="qp-cost-cell">
            <span className="qp-cost-label">{t("channelDiscount")}</span>
            <b data-testid="qp-cost-discount" data-kind={metrics.hasDiscount ? "known" : "unknown"}>
              {metrics.hasDiscount ? formatUsageCostRatio(metrics.discount) : "—"}
            </b>
          </div>
          <div className="qp-cost-cell">
            <span className="qp-cost-label">{t("comparable")}</span>
            <b data-testid="qp-cost-comparable">
              {`${metrics.comparableRequests} / ${metrics.totalRequests}`}
            </b>
          </div>
        </div>
      ) : null}

      {hints.length > 0 ? (
        <p className="qp-cost-hint">{hints.join(" · ")}</p>
      ) : null}

      {metrics.exchangeDates.length > 0 ? (
        <p className="qp-cost-hint" data-testid="qp-cost-rate-date">
          {`${t("exchangeRateDate")} ${metrics.exchangeDates.join(", ")}`}
        </p>
      ) : null}
    </section>
  );
}

export default CostSection;
