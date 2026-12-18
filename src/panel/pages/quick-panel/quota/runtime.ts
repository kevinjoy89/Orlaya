/**
 * Quick panel quota runtime.
 *
 * Owns cache-first loading, the five minute visible-only refresh loop,
 * provider-aware cooldowns, abort handling and state subscriptions for the
 * quota tab. React only binds visibility to start()/stop().
 */
import { fetchLocalAgentSnapshot } from "@/shared/services/localAgentQuota";
import {
  CLAUDE_REFRESH_INTERVAL_MS,
  REFRESH_INTERVAL_MS,
} from "@/panel/pages/dashboard/usage/components/ProviderLimits/utils";
import type { QuotaConnection, QuotaData } from "@/panel/pages/dashboard/usage/components/ProviderLimits/types";
import {
  buildQuotaItems,
  maskAccountLabel,
  sortQuotaItems,
  type QuotaItemView,
} from "./model";
import {
  QUICK_PANEL_QUOTA_CACHE_KEY,
  sanitizeLocalQuota,
  sanitizeProviderQuota,
  sanitizeQuotaConnection,
  type QuotaCacheEntry,
  type SafeQuotaData,
} from "./sources";
import {
  computeLowestRemaining,
  resolveWatchScope,
  selectTightestWindow,
  toWatchlistItem,
  toggleStar as toggleStarInList,
  type LowestRemaining,
  type WatchScope,
} from "../watchlist/model";
import {
  readWatchlist as readWatchlistFromSettings,
  writeWatchlist as writeWatchlistToSettings,
  type WatchlistWriteResult,
} from "../watchlist/storage";
import {
  WATCH_SNAPSHOT_KEY,
  type WatchSnapshotEntry,
} from "../watchlist/snapshot";
import type { ReminderInput } from "../watchlist/reminders";
import { publishTrayWatchScope as defaultPublishTrayScope } from "../watchlist/publish";

export const QUICK_PANEL_QUOTA_REFRESH_MS = 5 * 60 * 1000;
export const QUICK_PANEL_QUOTA_MANUAL_COOLDOWN_MS = REFRESH_INTERVAL_MS;

/**
 * Remove the quick panel's own quota cache, used when the session locks.
 */
export function clearQuickPanelQuotaCache(): void {
  // Remove legacy unscoped snapshots even on the first launch after an upgrade
  for (const key of [QUICK_PANEL_QUOTA_CACHE_KEY, WATCH_SNAPSHOT_KEY]) {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // The current session uses memory only, even when storage is unavailable
    }
  }
}

export interface QuotaPreferences {
  maskAccountInfo: boolean;
}

export interface QuotaLocalSnapshot {
  connections: QuotaConnection[];
  quotaData: Record<string, QuotaData>;
}

export interface QuotaRuntimeDeps {
  /** Ask the parent session to lock after the gateway rejected a read */
  onUnauthorized?: () => void;
  fetchProviderConnections: (signal?: AbortSignal) => Promise<QuotaConnection[]>;
  fetchProviderQuota: (
    connection: QuotaConnection,
    options: { force: boolean; signal?: AbortSignal },
  ) => Promise<unknown>;
  fetchLocalSnapshot: (options: { force?: boolean }) => Promise<QuotaLocalSnapshot>;
  readPreferences: (signal?: AbortSignal) => Promise<QuotaPreferences>;
  readCache: () => Record<string, QuotaCacheEntry>;
  writeCache: (entries: Record<string, QuotaCacheEntry>) => void;
  /** Persisted starred project ids shared with the main window */
  readWatchlist: (signal?: AbortSignal) => Promise<string[]>;
  /** Persist the starred project ids */
  writeWatchlist: (stars: string[]) => Promise<WatchlistWriteResult>;
  /** Publish the reminder inputs the overview reads without querying providers */
  writeWatchSnapshot: (entries: WatchSnapshotEntry[]) => void;
  /** Publish the watch scope percentages the macOS menu bar reduces */
  publishTrayScope: (items: unknown[]) => Promise<void>;
  now: () => number;
  intervalMs: number;
}

export interface QuotaRuntimeState {
  accounts: QuotaItemView[];
  /** Persisted starred project ids */
  stars: string[];
  watchlistKnown: boolean;
  /** Which projects feed the overview reminders and the lowest remaining quota */
  watchScope: WatchScope;
  /** Lowest remaining quota across the watch scope */
  lowest: LowestRemaining;
  loaded: boolean;
  refreshing: boolean;
  failed: boolean;
  throttled: boolean;
  maskAccountInfo: boolean;
  updatedAt: number | null;
}

export interface QuotaRuntime {
  getState(): QuotaRuntimeState;
  subscribe(listener: () => void): () => void;
  start(): void;
  stop(): void;
  refresh(manual?: boolean): Promise<void>;
  refreshWatchlist(): Promise<void>;
  /** Star or unstar one project and persist the new list */
  toggleStar(id: string): Promise<WatchlistWriteResult>;
  clear(): void;
  dispose(): void;
}

export class QuotaFetchError extends Error {
  status: number;

  constructor(status: number, message = "quota request failed", readonly sessionExpired = false) {
    super(message);
    this.name = "QuotaFetchError";
    this.status = status;
  }
}

function isAuthNoteType(noteType: string | null | undefined): boolean {
  return noteType === "auth" || noteType === "credentials";
}

function errorStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" && Number.isFinite(status) ? status : null;
}

function isAbortError(error: unknown): boolean {
  return Boolean(error && typeof error === "object" && (error as { name?: unknown }).name === "AbortError");
}

function emptySafeData(): SafeQuotaData {
  return { quotas: [], noteType: null, cachedAt: null, isCachedSnapshot: false };
}

/**
 * Minimum interval before a non-manual refresh may query a provider again.
 *
 * @param provider Provider id
 * @return Interval in milliseconds
 */
export function autoRefreshIntervalFor(provider: string): number {
  return provider === "claude" ? CLAUDE_REFRESH_INTERVAL_MS : QUICK_PANEL_QUOTA_REFRESH_MS;
}

/**
 * Minimum interval before a manual refresh may force a provider query again.
 *
 * @param provider Provider id
 * @return Interval in milliseconds
 */
export function manualCooldownFor(provider: string): number {
  return provider === "claude" ? CLAUDE_REFRESH_INTERVAL_MS : QUICK_PANEL_QUOTA_MANUAL_COOLDOWN_MS;
}

async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const queue = [...items];
  const size = Math.max(1, Math.min(limit, queue.length || 1));
  const workers = Array.from({ length: size }, async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      if (item === undefined) break;
      await worker(item);
    }
  });
  await Promise.all(workers);
}

async function defaultFetchProviderConnections(signal?: AbortSignal): Promise<QuotaConnection[]> {
  const response = await fetch("/api/quick-panel/quota", {
    cache: "no-store",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    signal,
  });
  if (!response.ok) throw new QuotaFetchError(response.status);
  const data = await response.json();
  const connections = Array.isArray(data?.connections) ? data.connections : [];
  const safe: QuotaConnection[] = [];
  for (const raw of connections) {
    const connection = sanitizeQuotaConnection(raw);
    if (connection) safe.push(connection);
  }
  return safe;
}

async function defaultFetchProviderQuota(
  connection: QuotaConnection,
  options: { force: boolean; signal?: AbortSignal },
): Promise<unknown> {
  const query = options.force ? "&force=1" : "";
  const response = await fetch(`/api/quick-panel/quota?connectionId=${encodeURIComponent(connection.id)}${query}`, {
    cache: "no-store",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    signal: options.signal,
  });
  // The provider handler returns a fixed code for expired provider credentials
  // A gateway denial arrives before that handler and invalidates the session
  if (response.status === 401) {
    const body = await response.json().catch(() => null);
    if (body?.error !== "quota_unavailable") {
      throw new QuotaFetchError(401, "Gateway session expired", true);
    }
  }
  if (!response.ok) throw new QuotaFetchError(response.status);
  return response.json();
}

async function defaultFetchLocalSnapshot(options: { force?: boolean }): Promise<QuotaLocalSnapshot> {
  return fetchLocalAgentSnapshot(options.force === true);
}

async function defaultReadPreferences(signal?: AbortSignal): Promise<QuotaPreferences> {
  const response = await fetch("/api/quick-panel/quota?preferences=1", {
    cache: "no-store",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    signal,
  });
  if (!response.ok) throw new QuotaFetchError(response.status);
  const data = await response.json();
  return { maskAccountInfo: data?.maskAccountInfo !== false };
}

async function defaultReadWatchlist(signal?: AbortSignal): Promise<string[]> {
  return readWatchlistFromSettings(fetch, signal);
}

async function defaultWriteWatchlist(stars: string[]): Promise<WatchlistWriteResult> {
  return writeWatchlistToSettings(stars);
}

const DEFAULT_RUNTIME_DEPS: QuotaRuntimeDeps = {
  fetchProviderConnections: defaultFetchProviderConnections,
  fetchProviderQuota: defaultFetchProviderQuota,
  fetchLocalSnapshot: defaultFetchLocalSnapshot,
  readPreferences: defaultReadPreferences,
  readCache: () => ({}),
  writeCache: () => {},
  readWatchlist: defaultReadWatchlist,
  writeWatchlist: defaultWriteWatchlist,
  writeWatchSnapshot: () => {},
  publishTrayScope: defaultPublishTrayScope,
  now: () => Date.now(),
  intervalMs: QUICK_PANEL_QUOTA_REFRESH_MS,
};

/**
 * Create the quota runtime for one quick panel window.
 *
 * @param overrides Dependency overrides used by tests or specialized callers
 * @return Runtime with state subscription, visibility lifecycle and refresh APIs
 */
export function createQuotaRuntime(overrides: Partial<QuotaRuntimeDeps> = {}): QuotaRuntime {
  const deps: QuotaRuntimeDeps = { ...DEFAULT_RUNTIME_DEPS, ...overrides };
  const listeners = new Set<() => void>();
  let cache: Record<string, QuotaCacheEntry> = deps.readCache() || {};
  let lastProviderConnections: QuotaConnection[] | null = null;
  let lastLocalConnections: QuotaConnection[] | null = null;
  const lastAttemptAt = new Map<string, number>();
  let state: QuotaRuntimeState = {
    accounts: [],
    stars: [],
    watchlistKnown: false,
    watchScope: resolveWatchScope([], []),
    lowest: computeLowestRemaining([]),
    loaded: false,
    refreshing: false,
    failed: false,
    throttled: false,
    maskAccountInfo: true,
    updatedAt: null,
  };
  let active = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  let inFlight: Promise<void> | null = null;
  let abortController: AbortController | null = null;
  let generation = 0;
  let stars: string[] = [];
  let watchRevision = 0;
  let session = 0;
  let writes = Promise.resolve();
  let watchlistKnown = false;

  /** Recompute the watch scope and lowest quota from the current accounts */
  const applyWatchScope = (accounts: QuotaItemView[], nextStars: string[]) => {
    const watchScope = resolveWatchScope(
      watchlistKnown ? accounts.map((account) => toWatchlistItem(account)) : [],
      nextStars,
    );
    return { stars: nextStars, watchlistKnown, watchScope, lowest: computeLowestRemaining(watchScope.watched) };
  };

  /** Publish the reminder inputs so the overview never queries providers itself */
  const publishSnapshot = (accounts: QuotaItemView[]) => {
    const entries: ReminderInput[] = accounts.map((account) => ({
      ...toWatchlistItem(account),
      providerLabel: account.providerLabel,
      accountLabel: maskAccountLabel(account.accountLabel),
      ...selectTightestWindow(account.windows),
    }));
    try {
      deps.writeWatchSnapshot(entries);
    } catch {
      // The overview simply shows no reminders when the snapshot cannot be stored
    }
    // The macOS menu bar follows the same watch scope, but it reads through the
    // gateway. Failures stay swallowed inside the publisher so a display detail
    // can never fail the quota refresh.
    void deps.publishTrayScope(accounts.map((account) => toWatchlistItem(account))).catch(() => {});
  };

  const setState = (patch: Partial<QuotaRuntimeState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // Listener failures must not break the refresh loop
      }
    }
  };

  /**
   * Reject reads superseded by another read, a saved change or a session reset
   * @param signal Optional quota load cancellation
   * @return Whether this read supplied a current selection
   */
  const syncStars = async (signal?: AbortSignal) => {
    const revision = ++watchRevision;
    try {
      const saved = await deps.readWatchlist(signal);
      if (signal?.aborted) return false;
      if (revision !== watchRevision) return watchlistKnown;
      stars = saved;
      watchlistKnown = true;
      return true;
    } catch (error) {
      if (!signal?.aborted && revision === watchRevision && errorStatus(error) === 401) expire();
      return false;
    }
  };

  const performLoad = async (mode: "auto" | "manual", signal: AbortSignal, loadGeneration: number) => {
    const isStale = () => signal.aborted || loadGeneration !== generation;
    const now = deps.now();
    setState({ refreshing: true, throttled: false });

    let maskAccountInfo = true;
    try {
      const preferences = await deps.readPreferences(signal);
      if (preferences && typeof preferences.maskAccountInfo === "boolean") {
        maskAccountInfo = preferences.maskAccountInfo;
      }
    } catch (error) {
      if (!isStale() && errorStatus(error) === 401) return expire();
      // Masking defaults to on when preferences cannot be read
    }
    if (isStale()) return;

    // Stars are shared with the main window, so they are re-read on every load
    const starsLoaded = await syncStars(signal);
    if (isStale()) return;

    let providerConnectionsFailed = false;
    let localFailed = false;
    let providerConnections: QuotaConnection[];
    let localConnections: QuotaConnection[];
    let localSnapshot: QuotaLocalSnapshot | null = null;

    const [providerResult, localResult] = await Promise.allSettled([
      deps.fetchProviderConnections(signal).catch((error) => {
        // Do not wait for a slow local agent before dropping a rejected session
        if (!isStale() && errorStatus(error) === 401) expire();
        throw error;
      }),
      deps.fetchLocalSnapshot({ force: false }),
    ]);
    if (isStale()) return;

    if (providerResult.status === "fulfilled") {
      const safe: QuotaConnection[] = [];
      for (const raw of Array.isArray(providerResult.value) ? providerResult.value : []) {
        const connection = sanitizeQuotaConnection(raw);
        if (connection) safe.push(connection);
      }
      providerConnections = safe;
      lastProviderConnections = safe;
    } else {
      providerConnectionsFailed = true;
      providerConnections = lastProviderConnections ? [...lastProviderConnections] : [];
    }

    if (localResult.status === "fulfilled") {
      localSnapshot = localResult.value || { connections: [], quotaData: {} };
      const safeLocal: QuotaConnection[] = [];
      for (const raw of Array.isArray(localSnapshot.connections) ? localSnapshot.connections : []) {
        const connection = sanitizeQuotaConnection(raw);
        if (connection) safeLocal.push(connection);
      }
      localConnections = safeLocal;
      lastLocalConnections = safeLocal;
    } else {
      localFailed = true;
      localConnections = lastLocalConnections ? [...lastLocalConnections] : [];
    }

    const nextCache: Record<string, QuotaCacheEntry> = { ...cache };
    if (localSnapshot) {
      const quotaMap = localSnapshot.quotaData || {};
      for (const connection of localConnections) {
        if (!Object.prototype.hasOwnProperty.call(quotaMap, connection.id)) continue;
        const data = sanitizeLocalQuota(quotaMap[connection.id]);
        nextCache[connection.id] = {
          data,
          fetchedAt: now,
          authRequired: isAuthNoteType(data.noteType),
        };
      }
    }

    let throttled = false;
    let providerQuotaFailed = false;
    const targetConnections = providerConnections.filter((connection) => {
      const cached = nextCache[connection.id];
      const attempts: number[] = [];
      const memoryAttempt = lastAttemptAt.get(connection.id);
      if (typeof memoryAttempt === "number" && Number.isFinite(memoryAttempt)) attempts.push(memoryAttempt);
      if (cached && Number.isFinite(cached.fetchedAt)) attempts.push(cached.fetchedAt);
      const lastAttempt = attempts.length > 0 ? Math.max(...attempts) : null;
      const elapsed = lastAttempt === null ? Number.POSITIVE_INFINITY : now - lastAttempt;
      const provider = String(connection.provider || "");
      const minInterval = mode === "manual"
        ? manualCooldownFor(provider)
        : autoRefreshIntervalFor(provider);
      if (elapsed < minInterval) {
        if (mode === "manual") throttled = true;
        return false;
      }
      return true;
    });

    await mapWithConcurrency(targetConnections, 4, async (connection) => {
      if (isStale()) return;
      try {
        const raw = await deps.fetchProviderQuota(connection, {
          force: mode === "manual",
          signal,
        });
        if (isStale()) return;
        const completedAt = deps.now();
        lastAttemptAt.set(connection.id, completedAt);
        const data = Array.isArray((raw as SafeQuotaData)?.quotas)
          ? sanitizeLocalQuota(raw)
          : sanitizeProviderQuota(String(connection.provider || ""), raw);
        nextCache[connection.id] = {
          data,
          fetchedAt: completedAt,
          authRequired: isAuthNoteType(data.noteType),
        };
      } catch (error) {
        if (isStale() || isAbortError(error)) return;
        const completedAt = deps.now();
        lastAttemptAt.set(connection.id, completedAt);
        if (error instanceof QuotaFetchError && error.sessionExpired) return expire();
        if (errorStatus(error) === 401) {
          nextCache[connection.id] = {
            data: nextCache[connection.id]?.data || emptySafeData(),
            fetchedAt: completedAt,
            authRequired: true,
          };
        } else {
          providerQuotaFailed = true;
        }
      }
    });
    if (isStale()) return;

    const connections = [...providerConnections, ...localConnections];
    const anyFailed = !starsLoaded || providerConnectionsFailed || localFailed || providerQuotaFailed;
    if (connections.length === 0 && anyFailed) {
      setState({ refreshing: false, failed: true });
      return;
    }

    if (connections.length > 0) {
      const validIds = new Set(connections.map((connection) => connection.id));
      for (const key of Object.keys(nextCache)) {
        if (!validIds.has(key)) delete nextCache[key];
      }
    }
    cache = nextCache;
    deps.writeCache(cache);

    const inputs = connections.map((connection) => {
      const entry = cache[connection.id];
      return {
        connection,
        quota: entry?.data || null,
        authRequired: entry?.authRequired === true,
      };
    });
    const accounts = sortQuotaItems(buildQuotaItems(inputs));
    if (watchlistKnown) publishSnapshot(accounts);
    setState({
      accounts,
      ...applyWatchScope(accounts, stars),
      loaded: true,
      refreshing: false,
      failed: anyFailed,
      throttled: mode === "manual" ? throttled : false,
      maskAccountInfo,
      updatedAt: anyFailed ? state.updatedAt : now,
    });
  };

  const load = (mode: "auto" | "manual"): Promise<void> => {
    if (inFlight) return inFlight;
    const controller = new AbortController();
    abortController = controller;
    const loadGeneration = generation;
    const promise = performLoad(mode, controller.signal, loadGeneration)
      .catch((error) => {
        if (isAbortError(error) || controller.signal.aborted || loadGeneration !== generation) return;
        setState({ failed: true, refreshing: false });
      })
      .finally(() => {
        if (inFlight === promise) inFlight = null;
        if (abortController === controller) abortController = null;
      });
    inFlight = promise;
    return promise;
  };

  const start = () => {
    if (active) return;
    active = true;
    void load("auto");
    if (timer === null) {
      timer = setInterval(() => {
        if (!active) return;
        void load("auto");
      }, deps.intervalMs);
    }
  };

  const stop = () => {
    if (!active && timer === null && !inFlight) return;
    active = false;
    generation += 1;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    abortController?.abort();
    abortController = null;
    inFlight = null;
    // Masking is a saved preference, so a reopen keeps the last known value
    // until the fresh preferences replace it
    if (state.refreshing) setState({ refreshing: false });
  };

  const refresh = (manual = true): Promise<void> => {
    if (!active) return Promise.resolve();
    if (inFlight) return inFlight;
    return load(manual ? "manual" : "auto");
  };

  /**
   * Serialize whole-list writes so each toggle starts from the last saved list
   * @param id Project to toggle
   * @return Save result for this toggle
   */
  const toggleStar = (id: string): Promise<WatchlistWriteResult> => {
    const owner = session;
    const operation = writes.then(async () => {
      if (owner !== session || !watchlistKnown) return { ok: false, stars: [] };
      const next = toggleStarInList(stars, id);
      const result = await deps.writeWatchlist(next);
      if (owner !== session) return result;
      if (result.unauthorized) expire();
      if (!result.ok) return result;
      watchRevision += 1;
      stars = result.stars;
      publishSnapshot(state.accounts);
      setState(applyWatchScope(state.accounts, stars));
      return result;
    }).catch(() => ({ ok: false, stars: [] }));
    writes = operation.then(() => {});
    return operation;
  };

  const clear = () => {
    session += 1;
    watchRevision += 1;
    stop();
    generation += 1;
    cache = {};
    lastAttemptAt.clear();
    lastProviderConnections = null;
    lastLocalConnections = null;
    try {
      deps.writeCache({});
    } catch {
      // Cache cleanup is best-effort
    }
    // A locked session must not leak quota values into the overview
    try {
      deps.writeWatchSnapshot([]);
    } catch {
      // Best-effort cleanup, same as the quota cache above
    }
    setState({
      accounts: [],
      // Stars are persisted preferences, not session data, so a locked session
      // keeps the scope while dropping every visible quota value
      ...applyWatchScope([], stars),
      loaded: false,
      refreshing: false,
      failed: false,
      throttled: false,
      updatedAt: null,
    });
  };

  /** Forget the rejected identity before notifying the parent session */
  const expire = () => {
    stars = [];
    watchlistKnown = false;
    clear();
    deps.onUnauthorized?.();
  };

  return {
    getState: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    stop,
    refresh,
    /**
     * Re-read the saved stars after the main window edits the same list
     *
     * Runs only while the runtime is stopped and has loaded once, so the
     * re-read cannot race the polling loop; a superseded session or a failed
     * read leaves the scope as is.
     *
     * @return Resolves after the published scope reflects the saved selection
     */
    refreshWatchlist: async () => {
      const owner = session;
      if (active || !state.loaded || !(await syncStars()) || owner !== session) return;
      if (!state.watchlistKnown) publishSnapshot(state.accounts);
      setState(applyWatchScope(state.accounts, stars));
    },
    toggleStar,
    clear,
    dispose: () => {
      session += 1;
      watchRevision += 1;
      stop();
      listeners.clear();
    },
  };
}
