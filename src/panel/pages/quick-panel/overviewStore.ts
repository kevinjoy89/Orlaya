// Framework-agnostic state store for the quick panel usage overview
//
// The store owns the transient source and period selection, loads the tray
// defaults on activation and on every reopen, and guarantees that a response
// can only fill the source and selection that requested it.
//
// All freshness behaviour lives in the shared refresh controller: the cached
// summary of the same account and source shows before the refetch, concurrent
// refreshes are merged, a superseded answer is dropped, a failed refresh keeps
// the last successful value and timestamp, and a locked session clears both.

import { createPanelCache, type PanelCache } from "./refresh/cache";
import {
  createRefreshController,
  type RefreshControllerState,
  type RefreshTimer,
} from "./refresh/refreshController";
import {
  DEFAULT_TRAY_SELECTION,
  normalizeTrayDefaults,
  type OverviewPeriod,
  type OverviewSource,
  type TraySelection,
  type TraySummary,
} from "./overview";

export type OverviewStatus = "loading" | "ready" | "error";

export interface UsageOverviewState {
  source: OverviewSource;
  period: OverviewPeriod;
  status: OverviewStatus;
  /** Summary of the current source; null while loading another source */
  summary: TraySummary | null;
  /** Source the summary belongs to, so data of another source is never shown */
  summarySource: OverviewSource | null;
  /** True when the latest refresh failed; a previous summary may still be shown */
  error: boolean;
  /** Timestamp of the last successful fetch that produced the visible summary */
  updatedAt: number | null;
  /** True while a request is in flight, including a refetch over cached data */
  refreshing: boolean;
}

export type OverviewTimer = RefreshTimer;

export interface UsageOverviewDeps {
  loadDefaults: () => Promise<unknown>;
  fetchSummary: (source: OverviewSource, signal?: AbortSignal) => Promise<TraySummary>;
  /** Cache shared with the other panel tabs; created per store when omitted */
  cache?: PanelCache<TraySummary>;
  /** Account identity used as part of the cache key */
  identity?: string;
  now?: () => number;
  onInterval?: () => void;
  timer?: OverviewTimer;
  /** Visible refresh interval; null disables the polling loop */
  intervalMs?: number | null;
}

export interface UsageOverviewStore {
  getState(): UsageOverviewState;
  subscribe(listener: () => void): () => void;
  /** Follow the tray defaults for an active panel and fetch that source */
  activate(): Promise<void>;
  /** Restore tray defaults again whenever the reused panel is shown */
  reopen(): Promise<void>;
  /** Drop visible data and invalidate any in-flight request */
  clear(): void;
  /** Adopt a new account identity, dropping data that belongs to the old one */
  setIdentity(identity: string): void;
  /** Start or stop the visible polling loop */
  start(): void;
  stop(): void;
  /** Change the auto refresh preference; a new interval re-arms the timer */
  setAutoRefresh(enabled: boolean, intervalSeconds?: number): void;
  selectSource(source: OverviewSource): void;
  selectPeriod(period: OverviewPeriod): void;
  refresh(): Promise<void>;
  retry(): Promise<void>;
  dispose(): void;
}

const INITIAL_STATE: UsageOverviewState = {
  source: DEFAULT_TRAY_SELECTION.source,
  period: DEFAULT_TRAY_SELECTION.period,
  status: "loading",
  summary: null,
  summarySource: null,
  error: false,
  updatedAt: null,
  refreshing: false,
};

const DEFAULT_INTERVAL_MS = 30000;

// Two shown events of the same open gesture land within a second; a reopen
// inside this window reuses the value that just arrived instead of refetching
const REOPEN_FRESH_MS = 1000;

function mapStatus(controller: RefreshControllerState<TraySummary>): OverviewStatus {
  if (controller.status === "error") return "error";
  if (controller.status === "ready") return "ready";
  if (controller.status === "refreshing") return "ready";
  return "loading";
}

/**
 * Create a usage overview store with injectable defaults and summary loaders
 *
 * @param deps Bridge defaults loader, summary fetcher, cache, clock and timer
 * @return A store for the overview page and its tests
 */
export function createUsageOverviewStore(deps: UsageOverviewDeps): UsageOverviewStore {
  const cache = deps.cache ?? createPanelCache<TraySummary>();
  const controller = createRefreshController<TraySummary>({
    scope: "overview",
    cache,
    identity: deps.identity ?? "user:1",
    fetchData: (filters, signal) => {
      const source = filters.source;
      if (source !== "gateway" && source !== "local") {
        return Promise.reject(new Error("unsupported overview source"));
      }
      return deps.fetchSummary(source, signal);
    },
    now: deps.now,
    timer: deps.timer,
    onInterval: deps.onInterval,
  });
  if (deps.intervalMs !== undefined) controller.setIntervalMs(deps.intervalMs);

  let period: OverviewPeriod = DEFAULT_TRAY_SELECTION.period;
  let state: UsageOverviewState = INITIAL_STATE;
  let flow = 0;
  let disposed = false;
  // Remember whether the panel already adopted the tray defaults so an account
  // switch refetches for the new account instead of leaving the tab blank
  let activated = false;
  const listeners = new Set<() => void>();

  const sync = () => {
    const current = controller.getState();
    const source = current.filters.source;
    const overviewSource: OverviewSource = source === "local" ? "local" : "gateway";
    state = {
      source: overviewSource,
      period,
      status: mapStatus(current),
      summary: current.data,
      summarySource: current.data === null ? null : overviewSource,
      error: current.error,
      updatedAt: current.updatedAt,
      refreshing: current.fetching,
    };
    for (const listener of [...listeners]) listener();
  };

  controller.subscribe(sync);

  const readDefaults = async (): Promise<TraySelection> => {
    try {
      return normalizeTrayDefaults(await deps.loadDefaults());
    } catch {
      return { ...DEFAULT_TRAY_SELECTION };
    }
  };

  const applySelection = async (): Promise<void> => {
    if (disposed) return;
    activated = true;
    const flowToken = ++flow;
    const selection = await readDefaults();
    if (disposed || flowToken !== flow) return;
    period = selection.period;
    const current = controller.getState();
    if (current.filters.source === selection.source) {
      // Reopening the reused window with the same defaults must not stack a
      // second request: the cached value stays on screen and only a stale one
      // is refetched
      state = { ...state, period };
      for (const listener of [...listeners]) listener();
      await controller.refreshIfStale(REOPEN_FRESH_MS);
      return;
    }
    // A different default source resets the visible state so the previous
    // source never flashes while the new answer is loading
    state = { ...INITIAL_STATE, period };
    for (const listener of [...listeners]) listener();
    controller.setFilters({ source: selection.source });
    await controller.whenSettled();
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      if (disposed) return () => {};
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    activate: applySelection,
    reopen: applySelection,
    clear: () => {
      if (disposed) return;
      flow += 1;
      activated = false;
      controller.clear();
      controller.setIntervalMs(null);
      state = { ...INITIAL_STATE, period };
      for (const listener of [...listeners]) listener();
    },
    setIdentity: (identity) => {
      if (disposed) return;
      controller.setIdentity(identity);
      // Data of the previous account is gone; the new account needs its own
      // answer, and its own cache entry may already be available
      if (activated) void applySelection();
    },
    start: () => {
      if (disposed) return;
      controller.start();
    },
    stop: () => {
      // A pending defaults read must not restart collection after collapse
      flow += 1;
      controller.stop();
    },
    setAutoRefresh: (enabled, intervalSeconds) => {
      if (!enabled) {
        controller.setIntervalMs(null);
        return;
      }
      const seconds =
        typeof intervalSeconds === "number" && intervalSeconds > 0
          ? intervalSeconds
          : DEFAULT_INTERVAL_MS / 1000;
      controller.setIntervalMs(seconds * 1000);
    },
    selectSource: (source) => {
      if (disposed) return;
      controller.setFilters({ source });
    },
    selectPeriod: (next) => {
      if (disposed || next === period) return;
      period = next;
      state = { ...state, period };
      for (const listener of [...listeners]) listener();
    },
    refresh: async () => {
      if (disposed) return;
      await controller.refresh();
    },
    retry: async () => {
      if (disposed) return;
      await controller.retry();
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      flow += 1;
      controller.dispose();
      listeners.clear();
    },
  };
}
