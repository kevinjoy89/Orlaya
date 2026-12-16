import { translate } from "@/i18n/runtime";
import { formatUsageCostRatio, formatUsageMoney, type UsageCostDetail } from "@/shared/utils/usageMoney";

export function UsageCostHeaders({ referenceOnly = false }: { referenceOnly?: boolean } = {}) {
  return <th className="r">{translate(referenceOnly ? "Reference Cost" : "Cost")}</th>;
}

export function UsageCostCells({ pricing, referenceOnly = false }: { pricing?: UsageCostDetail | null; referenceOnly?: boolean }) {
  const { reference, channel, discount, legacy, exchangeRate } = pricing ?? {};
  const recordedCost = reference
    ? formatUsageMoney(reference)
    : legacy
      ? formatUsageMoney(legacy)
      : "—";
  const title = [
    !reference ? translate("No reference price") : null,
    exchangeRate ? `${translate("Exchange rate date")} ${exchangeRate.date}` : null,
  ].filter(Boolean).join(" · ") || undefined;

  return (
    <td className="r uc-num uc-cost-comparison" title={title}>
      <div className="uc-cost-amount" title={translate(reference ? "Reference Cost" : "Est. Cost")}>
        {recordedCost}
      </div>
      {!referenceOnly && <div className="uc-cost-amount">
        <span>{translate("Channel Cost")}</span>
        <strong>{channel ? formatUsageMoney(channel) : "—"}</strong>
        <span title={translate("Channel Cost Ratio")}>· {formatUsageCostRatio(discount)}</span>
      </div>}
    </td>
  );
}
