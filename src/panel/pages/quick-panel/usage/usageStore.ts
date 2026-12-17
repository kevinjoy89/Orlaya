// Framework-agnostic store for the quick panel usage page.
//
// It owns the source, period, metric and ranking dimension, remembers the
// metric and dimension through the preference store, and guarantees that an
// answer can only fill the source/period that requested it. A dimension the new
// source cannot rank by falls back through resolveUsageSelection, so switching
// the data source never leaves the page on an unavailable dimension.
import {
  parseUsageSnapshot,
  resolveUsageSelection,
  type QuickPanelUsageSnapshot,
  type UsageDimension,
  type UsageMetric,
  type UsageSource,
} from "./usageModel";
import {
  readUsagePreferences,
  writeUsagePreferences,
  type UsageStorage,
} from "./usagePreferences";
import { QUICK_PANEL_USAGE_PATH } from "@/shared/quickPanel/usage";

export type UsageStatus = "loading" | "ready" | "error";
export type UsagePeriod = QuickPanelUsageSnapshot["period"];

export interface UsageState {
  source: UsageSource;
  period: UsagePeriod;
  metric: UsageMetric;
  dimension: UsageDimension;
  status: UsageStatus;
  /** Snapshot of the current source and period; null while another one loads */
  snapshot: QuickPanelUsageSnapshot | null;
  /** True when the latest refresh failed; a previous snapshot may still be shown */
  error: boolean;
  updatedAt: number | null;
  refreshing: boolean;
}

export interface UsageStoreDeps {
  storage?: UsageStorage | null;
  fetchSummary: (
    source: UsageSource,
    period: UsagePeriod,
    signal?: AbortSignal,
  ) => Promise<QuickPanelUsageSnapshot>;
}

export interface UsageStore {
  getState(): UsageState;
  subscribe(listener: () => void): () => void;
  /** Adopt the given source/period and load it */
  activate(selection: { source: UsageSource; period: UsagePeriod }): Promise<void>;
  /** Drop visible data and invalidate any in-flight request */
  clear(): void;
  selectSource(source: UsageSource): void;
  selectPeriod(period: UsagePeriod): void;
  selectMetric(metric: UsageMetric): void;
  selectDimension(dimension: UsageDimension): void;
  refresh(): Promise<void>;
  retry(): Promise<void>;
  dispose(): void;
}

/**
 * Fetch and validate the usage snapshot of exactly one source and period.
 *
 * @param source Usage domain to request
 * @param period Period to request
 * @param signal Optional abort signal for a superseded request
 * @param fetchImpl Fetch implementation, injectable for tests
 * @return The normalized snapshot
 * @throws When the request fails or the payload is not a usage snapshot
 */
export async function fetchUsageSnapshot(
  source: UsageSource,
  period: UsagePeriod,
  signal?: AbortSignal,
  fetchImpl: typeof fetch = globalThis.fetch,
): Promise<QuickPanelUsageSnapshot> {
  const query = new URLSearchParams({ source, period });
  const response = await fetchImpl(`${QUICK_PANEL_USAGE_PATH}?${query.toString()}`, {
    cache: "no-store",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    signal,
  });
  if (!response.ok) throw new Error(`Usage request failed (${response.status})`);
  const parsed = parseUsageSnapshot(await response.json());
  if (!parsed) throw new Error(`Invalid usage snapshot for ${source}`);
  return parsed;
}

const INITIAL_STATE: UsageState = {
  source: "gateway",
  period: "day",
  metric: "tokens",
  dimension: "model",
  status: "loading",
  snapshot: null,
  updatedAt: null,
  refreshing: false,
  error: false,
};

/**
 * Create a usage store with injectable storage and summary loader.
 *
 * @param deps Preference storage and per-source snapshot fetcher
 * @return A store for the usage page and its tests
 */
export function createUsageStore(deps: UsageStoreDeps): UsageStore {
  const storage = deps.storage === undefined ? undefined : deps.storage;
  const preferences = readUsagePreferences(storage ?? null);
  let state: UsageState = {
    ...INITIAL_STATE,
    metric: preferences.metric,
    dimension: preferences.dimension,
  };
  const listeners = new Set<() => void>();
  let active = false;
  let disposed = false;
  let flow = 0;
  let request = 0;
  let controller: AbortController | null = null;

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  const setState = (patch: Partial<UsageState>) => {
    state = { ...state, ...patch };
    emit();
  };

  const persist = () => {
    writeUsagePreferences(storage ?? null, { metric: state.metric, dimension: state.dimension });
  };

  const abortCurrent = () => {
    controller?.abort();
    controller = null;
  };

  const runFetch = async (source: UsageSource, period: UsagePeriod, flowToken: number): Promise<void> => {
    const requestId = ++request;
    abortCurrent();
    const current = new AbortController();
    controller = current;
    setState({ refreshing: true });
    try {
      const snapshot = await deps.fetchSummary(source, period, current.signal);
      if (disposed || requestId !== request || flowToken !== flow) return;
      controller = null;
      setState({ status: "ready", refreshing: false, updatedAt: Date.now(), snapshot, error: false });
    } catch {
      if (disposed || requestId !== request || flowToken !== flow || current.signal.aborted) return;
      controller = null;
      if (state.snapshot && state.source === source && state.period === period) {
        setState({ status: "ready", error: true, refreshing: false });
      } else {
        setState({ status: "error", snapshot: null, error: true, refreshing: false });
      }
    }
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
    activate: async (selection) => {
      if (disposed) return;
      // Reopening the same period can cross midnight even with polling disabled
      if (active && selection.source === state.source && selection.period === state.period) {
        if (!controller) await runFetch(state.source, state.period, flow);
        return;
      }
      const flowToken = ++flow;
      active = true;
      abortCurrent();
      const resolved = resolveUsageSelection(selection.source, state);
      state = { ...state, ...resolved };
      setState({
        source: selection.source,
        period: selection.period,
        status: "loading",
        updatedAt: null,
        snapshot: null,
        error: false,
      });
      persist();
      await runFetch(selection.source, selection.period, flowToken);
    },
    clear: () => {
      if (disposed) return;
      flow += 1;
      request += 1;
      abortCurrent();
      active = false;
      setState({ status: "loading", updatedAt: null, refreshing: false, snapshot: null, error: false });
    },
    selectSource: (source) => {
      if (disposed || !active || source === state.source) return;
      const flowToken = ++flow;
      abortCurrent();
      // The new source decides which dimension is still available.
      const resolved = resolveUsageSelection(source, state);
      state = { ...state, ...resolved };
      setState({
        source,
        status: "loading",
        updatedAt: null,
        snapshot: null,
        error: false,
      });
      persist();
      void runFetch(source, state.period, flowToken);
    },
    selectPeriod: (period) => {
      if (disposed || !active || period === state.period) return;
      const flowToken = ++flow;
      abortCurrent();
      setState({ period, status: "loading", updatedAt: null, refreshing: false, snapshot: null, error: false });
      void runFetch(state.source, period, flowToken);
    },
    selectMetric: (metric) => {
      if (disposed || metric === state.metric) return;
      state = { ...state, metric };
      persist();
      setState({ metric });
    },
    selectDimension: (dimension) => {
      if (disposed || dimension === state.dimension) return;
      state = { ...state, dimension };
      persist();
      setState({ dimension });
    },
    refresh: async () => {
      if (disposed || !active || controller || state.status === "loading") return;
      await runFetch(state.source, state.period, flow);
    },
    retry: async () => {
      if (disposed || !active || controller) return;
      const flowToken = flow;
      if (state.snapshot) setState({ error: false });
      else setState({ status: "loading", updatedAt: null, refreshing: false, snapshot: null, error: false });
      await runFetch(state.source, state.period, flowToken);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      flow += 1;
      request += 1;
      abortCurrent();
      active = false;
      listeners.clear();
    },
  };
}
