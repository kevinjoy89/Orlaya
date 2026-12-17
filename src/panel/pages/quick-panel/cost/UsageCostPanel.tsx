// Channel cost panel for the quick panel usage page.
//
// The usage page owns the token, trend and ranking figures. This panel only
// adds the channel cost, the channel discount and the comparable request count
// of the selection the overview store holds, so both tabs always describe the
// same records. Amounts of another source or period are never shown.
import { CostSection } from "./CostSection";
import type { UsageCostState } from "./costStore";
import type { OverviewPeriod, OverviewSource } from "../overview";
import type { QuickPanelLocale } from "../strings";

export interface UsageCostPanelProps {
  locale: QuickPanelLocale;
  source: OverviewSource;
  period: OverviewPeriod;
  state: UsageCostState;
}

/**
 * Render the cost block of the usage page for exactly one selection.
 *
 * @param props Active locale, the expected selection and the cost store state
 * @return The rendered usage cost panel
 */
export function UsageCostPanel({ locale, source, period, state }: UsageCostPanelProps) {
  const matches = state.source === source && state.period === period;
  const scoped: UsageCostState = matches
    ? state
    : { source, period, status: "loading", summary: null, updatedAt: null, error: false };

  return (
    <div
      className="qp-usage-cost-panel"
      data-testid="qp-usage-cost-detail"
      data-source={source}
      data-period={period}
      data-state={scoped.status}
    >
      <CostSection locale={locale} variant="usage" state={scoped} />
    </div>
  );
}

export default UsageCostPanel;
