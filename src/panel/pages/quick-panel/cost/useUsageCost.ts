// React binding for the quick panel cost store.
//
// The overview and the usage page share one selection: both read the source
// and period of the overview store and load the matching cost summary, so
// switching either filter keeps the cost figures of the two pages in sync.
import { useLayoutEffect, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import {
  createUsageCostStore,
  fetchUsageCostSummary,
  type UsageCostState,
} from "./costStore";
import type { OverviewPeriod, OverviewSource } from "../overview";
import type { UsageCostSummary } from "@/shared/utils/usageMoney";

export interface UseUsageCostOptions {
  /** Only load while the gateway session is ready */
  enabled: boolean;
  /** Only load while the panel is on screen; a hidden window keeps its last value */
  visible: boolean;
  source: OverviewSource;
  period: OverviewPeriod;
  /** Injectable summary loader for tests and embedding */
  fetchSummary?: (
    source: OverviewSource,
    period: OverviewPeriod,
    signal?: AbortSignal,
  ) => Promise<UsageCostSummary>;
}

export interface UseUsageCostResult {
  state: UsageCostState;
  refresh: () => Promise<void>;
}

/**
 * Bind the cost store to the active source and period.
 *
 * A selection change reloads the summary; losing the session drops the visible
 * amounts so a locked panel never shows a stale cost figure. A hidden panel
 * keeps the last summary and does not start a load the user cannot see.
 *
 * @param options Session readiness, panel visibility, the active selection and an optional loader
 * @return The cost state of the current selection
 */
export function useUsageCost(options: UseUsageCostOptions): UseUsageCostResult {
  const { enabled, visible, source, period } = options;
  const storeRef = useRef<ReturnType<typeof createUsageCostStore> | null>(null);
  if (!storeRef.current) {
    storeRef.current = createUsageCostStore({
      fetchSummary:
        options.fetchSummary ??
        ((nextSource, nextPeriod, signal) =>
          fetchUsageCostSummary(
            nextSource,
            nextPeriod,
            globalThis.fetch.bind(globalThis) as typeof fetch,
            signal,
          )),
    });
  }
  const store = storeRef.current;
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);

  useLayoutEffect(() => {
    if (!enabled) {
      store.clear();
      return;
    }
    if (visible) void store.load(source, period);
  }, [enabled, visible, source, period, store]);

  useEffect(() => () => store.dispose(), [store]);

  return useMemo(() => ({
    state,
    refresh: () => enabled && visible ? store.load(source, period) : Promise.resolve(),
  }), [enabled, visible, source, period, state, store]);
}
