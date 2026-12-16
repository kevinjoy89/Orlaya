// Framework-agnostic state store for the quick panel usage overview
//
// The store owns the transient source and period selection, loads the tray
// defaults on activation and on every reopen, and guarantees that a response
// can only fill the source and selection that requested it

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
}

export interface UsageOverviewDeps {
  loadDefaults: () => Promise<unknown>;
  fetchSummary: (source: OverviewSource, signal?: AbortSignal) => Promise<TraySummary>;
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
};

/**
 * Create a usage overview store with injectable defaults and summary loaders
 *
 * @param deps Bridge defaults loader and per-source summary fetcher
 * @return A store for the overview page and its tests
 */
export function createUsageOverviewStore(deps: UsageOverviewDeps): UsageOverviewStore {
  let state: UsageOverviewState = INITIAL_STATE;
  const listeners = new Set<() => void>();
  let active = false;
  let disposed = false;
  let flow = 0;
  let request = 0;
  let controller: AbortController | null = null;

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  const setState = (patch: Partial<UsageOverviewState>) => {
    state = { ...state, ...patch };
    emit();
  };

  const abortCurrent = () => {
    controller?.abort();
    controller = null;
  };

  const readDefaults = async (): Promise<TraySelection> => {
    try {
      return normalizeTrayDefaults(await deps.loadDefaults());
    } catch {
      return { ...DEFAULT_TRAY_SELECTION };
    }
  };

  const runFetch = async (source: OverviewSource, flowToken: number): Promise<void> => {
    const requestId = ++request;
    abortCurrent();
    const current = new AbortController();
    controller = current;
    try {
      const summary = await deps.fetchSummary(source, current.signal);
      if (disposed || requestId !== request || flowToken !== flow) return;
      controller = null;
      setState({ status: "ready", summary, summarySource: source, error: false });
    } catch {
      if (disposed || requestId !== request || flowToken !== flow || current.signal.aborted) return;
      controller = null;
      if (state.summary && state.summarySource === source) {
        setState({ status: "ready", error: true });
      } else {
        setState({ status: "error", summary: null, summarySource: null, error: true });
      }
    }
  };

  const resetToDefaults = async (): Promise<void> => {
    if (disposed) return;
    const flowToken = ++flow;
    active = true;
    abortCurrent();
    setState({ status: "loading", summary: null, summarySource: null, error: false });
    const selection = await readDefaults();
    if (disposed || flowToken !== flow || !active) return;
    setState({
      source: selection.source,
      period: selection.period,
      status: "loading",
      summary: null,
      summarySource: null,
      error: false,
    });
    await runFetch(selection.source, flowToken);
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
    activate: resetToDefaults,
    reopen: resetToDefaults,
    clear: () => {
      if (disposed) return;
      flow += 1;
      request += 1;
      abortCurrent();
      active = false;
      setState({ status: "loading", summary: null, summarySource: null, error: false });
    },
    selectSource: (source) => {
      if (disposed || !active || source === state.source) return;
      const flowToken = ++flow;
      abortCurrent();
      setState({ source, status: "loading", summary: null, summarySource: null, error: false });
      void runFetch(source, flowToken);
    },
    selectPeriod: (period) => {
      if (disposed || period === state.period) return;
      setState({ period });
    },
    refresh: async () => {
      if (disposed || !active || state.status === "loading") return;
      await runFetch(state.source, flow);
    },
    retry: async () => {
      if (disposed || !active) return;
      const source = state.source;
      const flowToken = flow;
      if (state.summary && state.summarySource === source) {
        setState({ error: false });
      } else {
        setState({ status: "loading", summary: null, summarySource: null, error: false });
      }
      await runFetch(source, flowToken);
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
