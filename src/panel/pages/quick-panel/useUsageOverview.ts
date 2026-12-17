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
  /** Event name the shell dispatches on every reopen */
  shownEvent?: string;
  /** Event name the shell dispatches when the panel is collapsed */
  hiddenEvent?: string;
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
  /** Injectable document target for tests */
  documentTarget?: Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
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
    shownEvent = "orlaya:quick-panel-shown",
    hiddenEvent = "orlaya:quick-panel-hidden",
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
  const enabledRef = useRef(enabled);

  useEffect(() => {
    store.setIdentity(identity);
  }, [identity, store]);

  useEffect(() => {
    store.setAutoRefresh(intervalMs !== null, intervalMs === null ? undefined : intervalMs / 1000);
  }, [intervalMs, store]);

  useEffect(() => {
    enabledRef.current = enabled;
    if (enabled) {
      void store.activate();
      store.start();
      return;
    }
    // An offline gateway keeps the visible value; a locked session must not
    // leave any account data behind
    store.stop();
    if (sessionStatus === "locked") store.clear();
  }, [enabled, sessionStatus, store]);

  useEffect(() => {
    const doc =
      options.documentTarget ?? (typeof document !== "undefined" ? document : undefined);
    if (!doc) return;
    const onVisibility = () => {
      if (!enabledRef.current) return;
      if (doc.visibilityState === "visible") {
        store.start();
        void store.refresh();
      } else {
        store.stop();
      }
    };
    doc.addEventListener("visibilitychange", onVisibility);
    return () => doc.removeEventListener("visibilitychange", onVisibility);
  }, [store, options.documentTarget]);

  useEffect(() => {
    const onShown = () => {
      if (!enabledRef.current) return;
      void store.reopen();
      store.start();
    };
    const onHidden = () => store.stop();
    window.addEventListener(shownEvent, onShown);
    window.addEventListener(hiddenEvent, onHidden);
    return () => {
      window.removeEventListener(shownEvent, onShown);
      window.removeEventListener(hiddenEvent, onHidden);
    };
  }, [store, shownEvent, hiddenEvent]);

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
