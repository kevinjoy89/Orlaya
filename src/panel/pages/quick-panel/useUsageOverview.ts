import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { quickPanelBridge } from "./bridge";
import {
  fetchTraySummary,
  type OverviewPeriod,
  type OverviewSource,
  type TraySummary,
} from "./overview";
import {
  createUsageOverviewStore,
  type UsageOverviewState,
  type UsageOverviewStore,
} from "./overviewStore";

export interface UseUsageOverviewOptions {
  /** Only fetch while the gateway session is ready */
  enabled: boolean;
  /** Event name the shell dispatches on every reopen */
  shownEvent?: string;
  /** Injectable tray defaults loader for tests and embedding */
  loadDefaults?: () => Promise<unknown>;
  /** Injectable per-source summary fetcher for tests and embedding */
  fetchSummary?: (source: OverviewSource, signal?: AbortSignal) => Promise<TraySummary>;
}

export interface UseUsageOverviewResult {
  state: UsageOverviewState;
  selectSource: (source: OverviewSource) => void;
  selectPeriod: (period: OverviewPeriod) => void;
  refresh: () => Promise<void>;
  retry: () => Promise<void>;
}

/**
 * Bind the overview store to the quick panel page lifecycle
 *
 * Activation follows the tray defaults, losing the session drops visible data
 * and every reopen event restores the tray defaults again
 *
 * @param options Session readiness and optional injectable loaders
 * @return The overview state and selection actions
 */
export function useUsageOverview(options: UseUsageOverviewOptions): UseUsageOverviewResult {
  const { enabled, shownEvent = "orlaya:quick-panel-shown" } = options;
  const storeRef = useRef<UsageOverviewStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = createUsageOverviewStore({
      loadDefaults: options.loadDefaults ?? (() => quickPanelBridge.trayDefaults()),
      fetchSummary:
        options.fetchSummary ??
        ((source, signal) =>
          fetchTraySummary(source, globalThis.fetch.bind(globalThis) as typeof fetch, signal)),
    });
  }
  const store = storeRef.current;
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);
  const enabledRef = useRef(enabled);

  useEffect(() => {
    enabledRef.current = enabled;
    if (enabled) void store.activate();
    else store.clear();
  }, [enabled, store]);

  useEffect(() => {
    const onShown = () => {
      if (enabledRef.current) void store.reopen();
    };
    window.addEventListener(shownEvent, onShown);
    return () => window.removeEventListener(shownEvent, onShown);
  }, [store, shownEvent]);

  useEffect(() => () => store.dispose(), [store]);

  return useMemo(
    () => ({
      state,
      selectSource: store.selectSource,
      selectPeriod: store.selectPeriod,
      refresh: store.refresh,
      retry: store.retry,
    }),
    [state, store],
  );
}
