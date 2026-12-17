import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { quickPanelBridge } from "./bridge";
import { createPanelCache } from "./refresh/cache";
import type { RefreshTimer } from "./refresh/refreshController";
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
  /**
   * Session status. Only a locked session drops the cache; an offline gateway
   * keeps the last successful value and timestamp so the failure is visible
   */
  sessionStatus?: "loading" | "ready" | "offline" | "locked";
  /** Visibility belongs to the persistent window, even across identity changes */
  visible: boolean;
  /** Injectable tray defaults loader for tests and embedding */
  loadDefaults?: () => Promise<unknown>;
  /** Injectable per-source summary fetcher for tests and embedding */
  fetchSummary?: (source: OverviewSource, signal?: AbortSignal) => Promise<TraySummary>;
  /** Cache identity of the signed-in account; a change drops the visible data */
  identity?: string;
  /** Visible refresh interval; null disables auto refresh */
  intervalMs?: number | null;
  /** Injectable clock for deterministic timestamps in tests */
  now?: () => number;
  onInterval?: () => void;
  /** Injectable timer for deterministic polling in tests */
  timer?: RefreshTimer;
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
 * and the cache, and every reopen event restores the tray defaults again. The
 * polling loop only runs while the window is visible and the session is ready.
 *
 * @param options Session readiness, identity, refresh interval and loaders
 * @return The overview state and selection actions
 */
export function useUsageOverview(options: UseUsageOverviewOptions): UseUsageOverviewResult {
  const {
    enabled,
    visible,
    identity = "user:1",
    intervalMs = 30000,
    sessionStatus,
  } = options;
  // One cache per panel window so the tabs could share it; the store keeps the
  // overview entries and is cleared as a whole when the session locks
  const cacheRef = useRef(createPanelCache<TraySummary>());
  const storeRef = useRef<UsageOverviewStore | null>(null);
  if (!storeRef.current) {
    storeRef.current = createUsageOverviewStore({
      loadDefaults: options.loadDefaults ?? (() => quickPanelBridge.trayDefaults()),
      fetchSummary:
        options.fetchSummary ??
        ((source, signal) =>
          fetchTraySummary(source, globalThis.fetch.bind(globalThis) as typeof fetch, signal)),
      cache: cacheRef.current,
      identity,
      now: options.now,
      timer: options.timer,
      onInterval: options.onInterval,
      intervalMs,
    });
  }
  const store = storeRef.current;
  const state = useSyncExternalStore(store.subscribe, store.getState, store.getState);

  useEffect(() => {
    store.setIdentity(identity);
  }, [identity, store]);

  useEffect(() => {
    store.setAutoRefresh(intervalMs !== null, intervalMs === null ? undefined : intervalMs / 1000);
  }, [intervalMs, store]);

  useEffect(() => {
    if (enabled && visible) {
      void store.activate();
      store.start();
      return;
    }
    // An offline gateway keeps the visible value; a locked session must not
    // leave any account data behind. Hiding follows the same path: a hidden
    // window stops polling and keeps the value it will show again.
    store.stop();
    if (sessionStatus === "locked") store.clear();
  }, [enabled, visible, sessionStatus, store]);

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
