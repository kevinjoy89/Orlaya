// Shared refresh and cache controller for the quick panel data tabs.
//
// Every tab (overview, quota, usage, routing) needs the same behaviour: show
// the cached value for the current identity and filters first, fetch once while
// visible, merge concurrent refreshes, drop superseded answers, keep the last
// successful value and timestamp on failure, and clear everything the moment
// the session locks. Keeping it here means the tabs cannot drift apart.
//
// The controller owns no React state: React binds visibility and settings
// through start()/stop()/setIntervalMs() and reads the state through a store
// subscription, which keeps the behaviour testable without a DOM.

import { cacheKey, type CacheKeyParts, type CacheScope, type PanelCache } from "./cache";

export type RefreshStatus = "idle" | "loading" | "refreshing" | "ready" | "error" | "locked";

export interface RefreshControllerState<T> {
  /** Current visible filters, normalized to strings for the cache key */
  filters: Record<string, string>;
  /** Identity the visible data belongs to */
  identity: string;
  status: RefreshStatus;
  data: T | null;
  /** Timestamp of the last successful fetch that produced `data` */
  updatedAt: number | null;
  /** True when the latest attempt failed while a previous value is still shown */
  error: boolean;
  /** True while a request is in flight */
  fetching: boolean;
}

export interface RefreshControllerDeps<T> {
  scope: CacheScope;
  cache: PanelCache<T>;
  /** Identity used until the session probe reports the real one */
  identity: string;
  fetchData: (filters: Record<string, string>, signal?: AbortSignal) => Promise<T>;
  now?: () => number;
  onInterval?: () => void;
  /** Injectable timer so tests can drive polling deterministically */
  timer?: RefreshTimer;
}

export interface RefreshTimer {
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

export interface RefreshController<T> {
  getState(): RefreshControllerState<T>;
  subscribe(listener: () => void): () => void;
  /** Set the visible filters; refetches only when the combination changed */
  setFilters(filters: Record<string, string | number | boolean | null | undefined>): void;
  /** Adopt a new account identity, dropping data of the previous account */
  setIdentity(identity: string): void;
  /** Start polling while the panel is visible; repeated calls are no-ops */
  start(): void;
  /** Stop polling and abort the in-flight request */
  stop(): void;
  /** Change the polling interval; null disables polling but keeps manual refresh */
  setIntervalMs(intervalMs: number | null): void;
  /** Manual refresh: merges with an in-flight request instead of stacking */
  refresh(): Promise<void>;
  /** Retry after a failure, keeping any previous value on screen */
  retry(): Promise<void>;
  /** Resolve once no request is in flight; used by callers that await a load */
  whenSettled(): Promise<void>;
  /**
   * Refresh only when the visible data is older than the given age; a repeated
   * reopen inside the window returns the running request instead of a new one
   */
  refreshIfStale(maxAgeMs: number): Promise<void>;
  /** Drop visible data, cache and timers but keep the identity for a retry */
  clear(): void;
  /** Drop visible data, cache and timers because the session is no longer valid */
  lock(): void;
  dispose(): void;
}

/** Default visible refresh interval, matching the panel default preference. */
const DEFAULT_INTERVAL_MS = 30000;

// Two shown events of one open gesture land within a second; a reopen inside
// this window reuses the value that just arrived instead of refetching
const SHOW_FRESH_MS = 1000;

const systemTimer: RefreshTimer = {
  setInterval: (fn, ms) => globalThis.setInterval(fn, ms),
  clearInterval: (handle) => globalThis.clearInterval(handle as ReturnType<typeof setInterval>),
};

function normalizeFilters(
  filters: Record<string, string | number | boolean | null | undefined>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(filters)) {
    if (value === undefined || value === null) continue;
    out[name] = String(value);
  }
  return out;
}

function sameFilters(a: Record<string, string>, b: Record<string, string>): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  return aKeys.every((key) => a[key] === b[key]);
}

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { name?: unknown }).name === "AbortError");
}

/**
 * Create the refresh controller for one quick panel data scope.
 *
 * @param deps Scope, cache, identity, fetcher, clock and timer
 * @return The controller the tab hook binds to React
 */
export function createRefreshController<T>(deps: RefreshControllerDeps<T>): RefreshController<T> {
  const now = deps.now ?? Date.now;
  const timer = deps.timer ?? systemTimer;
  const listeners = new Set<() => void>();

  let state: RefreshControllerState<T> = {
    filters: {},
    identity: deps.identity,
    status: "idle",
    data: null,
    updatedAt: null,
    error: false,
    fetching: false,
  };
  let active = false;
  let disposed = false;
  // The panel default is a 30 second refresh; null means auto refresh is off
  let intervalMs: number | null = DEFAULT_INTERVAL_MS;
  let handle: unknown = null;
  let controller: AbortController | null = null;
  let inFlight: Promise<void> | null = null;
  // Bumped whenever the visible identity or filters change; a late answer of a
  // previous generation is discarded instead of overwriting newer data
  let generation = 0;

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  const setState = (patch: Partial<RefreshControllerState<T>>) => {
    state = { ...state, ...patch };
    emit();
  };

  const keyParts = (): CacheKeyParts => ({
    scope: deps.scope,
    identity: state.identity,
    filters: state.filters,
  });

  const abortCurrent = () => {
    controller?.abort();
    controller = null;
  };

  const stopTimer = () => {
    if (handle !== null) {
      timer.clearInterval(handle);
      handle = null;
    }
  };

  const scheduleTimer = () => {
    stopTimer();
    if (!active || intervalMs === null) return;
    handle = timer.setInterval(() => {
      if (!active) return;
      void load("auto");
      deps.onInterval?.();
    }, intervalMs);
  };

  const adoptCached = () => {
    const cached = deps.cache.read(keyParts());
    if (!cached) {
      setState({ data: null, updatedAt: null });
      return;
    }
    setState({ data: cached.data, updatedAt: cached.updatedAt });
  };

  const load = (mode: "auto" | "manual" | "retry"): Promise<void> => {
    if (disposed || state.status === "locked") return Promise.resolve();
    // Concurrent refresh gestures share the running request instead of stacking
    if (inFlight) return inFlight;
    const generationToken = generation;
    const filters = { ...state.filters };
    const parts = keyParts();
    const current = new AbortController();
    controller = current;
    const hasValue = state.data !== null;
    setState({
      status: hasValue ? "refreshing" : "loading",
      fetching: true,
      ...(mode === "retry" ? { error: false } : {}),
    });
    const promise = (async () => {
      try {
        const data = await deps.fetchData(filters, current.signal);
        if (disposed || generationToken !== generation || current.signal.aborted) return;
        const updatedAt = now();
        deps.cache.write(parts, data, updatedAt);
        controller = null;
        setState({ data, updatedAt, status: "ready", error: false, fetching: false });
      } catch (error) {
        if (
          disposed ||
          generationToken !== generation ||
          current.signal.aborted ||
          isAbortError(error)
        ) {
          return;
        }
        controller = null;
        if (state.data !== null) {
          // A failed refresh keeps the previous value and its timestamp visible
          setState({ status: "ready", error: true, fetching: false });
        } else {
          setState({ data: null, updatedAt: null, status: "error", error: true, fetching: false });
        }
      } finally {
        if (inFlight === promise) inFlight = null;
      }
    })();
    inFlight = promise;
    return promise;
  };

  // A filter change is a user gesture on a visible tab, so it refetches right
  // away even before start(); start() then only re-arms the timer
  const refreshIfStale = (maxAgeMs: number): Promise<void> => {
    if (disposed || state.status === "locked") return Promise.resolve();
    if (inFlight) return inFlight;
    const age = state.updatedAt === null ? Number.POSITIVE_INFINITY : now() - state.updatedAt;
    if (age < maxAgeMs && state.data !== null) return Promise.resolve();
    return load("auto");
  };

  const resetForScopeChange = () => {
    generation += 1;
    abortCurrent();
    inFlight = null;
    adoptCached();
    void load("auto");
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
    setFilters: (filters) => {
      if (disposed || state.status === "locked") return;
      const next = normalizeFilters(filters);
      if (sameFilters(next, state.filters)) return;
      state = { ...state, filters: next };
      resetForScopeChange();
    },
    setIdentity: (identity) => {
      if (disposed || identity === state.identity) return;
      generation += 1;
      abortCurrent();
      inFlight = null;
      state = {
        ...state,
        identity,
        data: null,
        updatedAt: null,
        error: false,
        fetching: false,
        status: identity === "locked" ? "locked" : "idle",
      };
      if (identity === "locked") {
        stopTimer();
        deps.cache.dropIdentity(identity);
        emit();
        return;
      }
      adoptCached();
      if (active) void load("auto");
      else emit();
    },
    start: () => {
      if (disposed || state.status === "locked") return;
      if (active) return;
      active = true;
      adoptCached();
      scheduleTimer();
      // A reopen shows the cached value first and refetches only when it went
      // stale, so the second shown event of one gesture never adds a request
      refreshIfStale(SHOW_FRESH_MS);
    },
    stop: () => {
      if (!active && handle === null) return;
      active = false;
      generation += 1;
      stopTimer();
      abortCurrent();
      inFlight = null;
      if (state.fetching) setState({ fetching: false, status: state.data !== null ? "ready" : "idle" });
    },
    setIntervalMs: (next) => {
      if (next !== null && (!Number.isFinite(next) || next <= 0)) return;
      intervalMs = next;
      if (active) scheduleTimer();
    },
    refresh: () => load("manual"),
    retry: () => load("retry"),
    whenSettled: () => inFlight ?? Promise.resolve(),
    refreshIfStale,
    clear: () => {
      generation += 1;
      active = false;
      stopTimer();
      abortCurrent();
      inFlight = null;
      deps.cache.clear();
      // Clearing the filters too lets the next start() fetch the same scope again
      state = { ...state, filters: {} };
      setState({
        data: null,
        updatedAt: null,
        status: "idle",
        error: false,
        fetching: false,
      });
    },
    lock: () => {
      generation += 1;
      active = false;
      stopTimer();
      abortCurrent();
      inFlight = null;
      deps.cache.clear();
      setState({
        identity: "locked",
        data: null,
        updatedAt: null,
        status: "locked",
        error: false,
        fetching: false,
      });
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      generation += 1;
      active = false;
      stopTimer();
      abortCurrent();
      inFlight = null;
      listeners.clear();
    },
  };
}

/**
 * @param filters Active filters
 * @param scope Cache scope of the tab
 * @param identity Cache identity of the signed-in account
 * @return The cache key those parts resolve to
 */
export function scopeCacheKey(
  scope: CacheScope,
  identity: string,
  filters: Record<string, string>,
): string {
  return cacheKey({ scope, identity, filters });
}
