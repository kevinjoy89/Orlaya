import { useSyncExternalStore } from "react";
import type { OverviewPeriod, OverviewSource } from "../overview";
import type { QuickPanelLocale, QuickPanelTarget } from "../strings";
import type { QuickPanelStatus } from "../session";
import { resolveTabPolling } from "../refresh/tabPolling";
import { UsageView } from "./UsageView";
import type { UsageStore } from "./usageStore";
import type { UsageDimension, UsageMetric } from "./usageModel";
import "./usage.css";

export interface UsagePageProps {
  locale: QuickPanelLocale;
  /** True while the usage tab is the active quick panel page */
  active: boolean;
  /** False while the quick panel window is collapsed/hidden */
  visible: boolean;
  sessionStatus: QuickPanelStatus;
  store: UsageStore;
  onSelectSource: (source: OverviewSource) => void;
  onSelectPeriod: (period: OverviewPeriod) => void;
  onOpenMain: (target: QuickPanelTarget) => void;
}

/**
 * Stateful usage tab bound to the panel lifecycle and the overview selection.
 *
 * @param props Locale, page visibility, session status, selection and handoff
 * @return The rendered usage tab
 */
export function UsagePage({
  locale,
  active,
  visible,
  sessionStatus,
  store,
  onSelectSource,
  onSelectPeriod,
  onOpenMain,
}: UsagePageProps) {
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  if (!resolveTabPolling({ active, visible, sessionStatus })) return null;

  return (
    <UsageView
      locale={locale}
      state={state}
      onSelectSource={onSelectSource}
      onSelectPeriod={onSelectPeriod}
      onSelectMetric={(metric: UsageMetric) => store.selectMetric(metric)}
      onSelectDimension={(dimension: UsageDimension) => store.selectDimension(dimension)}
      onRetry={() => void store.retry()}
      onOpenAnalytics={() => onOpenMain("usage")}
    />
  );
}

export default UsagePage;
