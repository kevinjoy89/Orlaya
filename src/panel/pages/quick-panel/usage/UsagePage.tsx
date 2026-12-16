// Stateful usage tab.
//
// Starts the usage store only while the tab is active, the window is visible and
// the session is ready, follows the overview's source and period, and hands the
// complex filtering off to the main-window usage analytics.
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { OverviewPeriod, OverviewSource } from "../overview";
import type { QuickPanelLocale, QuickPanelTarget } from "../strings";
import type { QuickPanelStatus } from "../session";
import { QUICK_PANEL_REFRESH_EVENT } from "../quota/events";
import { resolveTabPolling } from "../refresh/tabPolling";
import { UsageView } from "./UsageView";
import {
  createUsageStore,
  fetchUsageSnapshot,
  type UsageStore,
  type UsageStoreDeps,
} from "./usageStore";
import type { UsageDimension, UsageMetric } from "./usageModel";
import "./usage.css";

export interface UsagePageProps {
  locale: QuickPanelLocale;
  /** True while the usage tab is the active quick panel page */
  active: boolean;
  /** False while the quick panel window is collapsed/hidden */
  visible: boolean;
  sessionStatus: QuickPanelStatus;
  source: OverviewSource;
  period: OverviewPeriod;
  onOpenMain: (target: QuickPanelTarget) => void;
  /** Injectable store dependencies for tests and embedding */
  deps?: Partial<UsageStoreDeps>;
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
  source,
  period,
  onOpenMain,
  deps,
}: UsagePageProps) {
  const [store] = useState<UsageStore>(() =>
    createUsageStore({
      storage: deps?.storage,
      fetchSummary:
        deps?.fetchSummary ??
        ((from, forPeriod, signal) =>
          fetchUsageSnapshot(from, forPeriod, signal, globalThis.fetch.bind(globalThis) as typeof fetch)),
    }),
  );
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const enabled = resolveTabPolling({ active, visible, sessionStatus });
  useEffect(() => {
    if (!enabled) {
      store.clear();
      return;
    }
    // The overview store owns source and period; this tab follows it so both
    // surfaces can never show different windows of the same data.
    void store.activate({ source, period });
    return () => store.clear();
  }, [enabled, source, period, store]);

  useEffect(() => {
    if (!enabled) return;
    const onRefresh = () => {
      void store.refresh();
    };
    window.addEventListener(QUICK_PANEL_REFRESH_EVENT, onRefresh);
    return () => window.removeEventListener(QUICK_PANEL_REFRESH_EVENT, onRefresh);
  }, [enabled, store]);

  useEffect(() => () => store.dispose(), [store]);

  const openAnalytics = useCallback(() => onOpenMain("usage"), [onOpenMain]);

  return (
    <UsageView
      locale={locale}
      state={state}
      onSelectSource={(next: OverviewSource) => store.selectSource(next)}
      onSelectPeriod={(next: OverviewPeriod) => store.selectPeriod(next)}
      onSelectMetric={(metric: UsageMetric) => store.selectMetric(metric)}
      onSelectDimension={(dimension: UsageDimension) => store.selectDimension(dimension)}
      onRetry={() => void store.retry()}
      onOpenAnalytics={openAnalytics}
    />
  );
}

export default UsagePage;
