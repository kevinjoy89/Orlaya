// Framework-agnostic store for the quick panel cost figures.
//
// The overview shows the reference cost of the selection and the usage page
// shows the channel cost and discount of the same selection, so both read one
// store. A response may only fill the source and period that requested it, and
// a failed refresh keeps the previous summary visible instead of blanking it.
import {
  buildQuickPanelCostMetrics,
  costEndpoint,
  parseUsageCostSummary,
  type QuickPanelCostMetrics,
} from "./costModel";
import type { OverviewPeriod, OverviewSource } from "../overview";
import type { UsageCostSummary } from "@/shared/utils/usageMoney";

export type CostStatus = "loading" | "ready" | "error";

export interface UsageCostState {
  source: OverviewSource;
  period: OverviewPeriod;
  status: CostStatus;
  /** Summary of the current selection; null while another selection loads */
  summary: UsageCostSummary | null;
  updatedAt: number | null;
  /** True when the latest refresh failed; a previous summary may still be shown */
  error: boolean;
}

export interface UsageCostDeps {
  fetchSummary: (
    source: OverviewSource,
    period: OverviewPeriod,
    signal?: AbortSignal,
  ) => Promise<UsageCostSummary>;
}

export interface UsageCostStore {
  getState(): UsageCostState;
  subscribe(listener: () => void): () => void;
  /** Load the summary of one selection, superseding any in-flight request */
  load(source: OverviewSource, period: OverviewPeriod): Promise<void>;
  /** Drop visible data and invalidate any in-flight request */
  clear(): void;
  dispose(): void;
}

const INITIAL_STATE: UsageCostState = {
  source: "gateway",
  period: "day",
  status: "loading",
  updatedAt: null,
  summary: null,
  error: false,
};

/**
 * Create a cost store with an injectable summary loader.
 *
 * @param deps Summary loader for one source and period
 * @return A store for the cost sections and their tests
 */
export function createUsageCostStore(deps: UsageCostDeps): UsageCostStore {
  let state: UsageCostState = INITIAL_STATE;
  const listeners = new Set<() => void>();
  let disposed = false;
  let request = 0;
  let controller: AbortController | null = null;

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };

  const setState = (patch: Partial<UsageCostState>) => {
    state = { ...state, ...patch };
    emit();
  };

  const abortCurrent = () => {
    controller?.abort();
    controller = null;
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
    load: async (source, period) => {
      if (disposed) return;
      if (controller && state.source === source && state.period === period) return;
      const requestId = ++request;
      abortCurrent();
      const current = new AbortController();
      controller = current;
      // A selection change must never show the previous selection's amounts,
      // while a refresh of the same selection keeps them until it settles
      const sameSelection = state.source === source && state.period === period;
      setState({
        source,
        period,
        status: "loading",
        updatedAt: sameSelection ? state.updatedAt : null,
        summary: sameSelection ? state.summary : null,
        error: sameSelection && state.error,
      });
      try {
        const summary = await deps.fetchSummary(source, period, current.signal);
        if (disposed || requestId !== request) return;
        controller = null;
        setState({ status: "ready", updatedAt: Date.now(), summary, error: false });
      } catch {
        if (disposed || requestId !== request || current.signal.aborted) return;
        controller = null;
        if (state.summary) setState({ status: "ready", error: true });
        else setState({ status: "error", summary: null, error: true });
      }
    },
    clear: () => {
      if (disposed) return;
      request += 1;
      abortCurrent();
      setState({ status: "loading", updatedAt: null, summary: null, error: false });
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      request += 1;
      abortCurrent();
      listeners.clear();
    },
  };
}

/**
 * Fetch and validate the cost summary of exactly one selection.
 *
 * @param source Usage domain to request
 * @param period Period to request
 * @param fetchImpl Fetch implementation, injectable for tests
 * @param signal Optional abort signal for a superseded request
 * @return The normalized summary
 * @throws When the request fails or the payload is not a cost summary
 */
export async function fetchUsageCostSummary(
  source: OverviewSource,
  period: OverviewPeriod,
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<UsageCostSummary> {
  const response = await fetchImpl(costEndpoint(source, period), {
    cache: "no-store",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    signal,
  });
  if (!response.ok) throw new Error(`Cost summary request failed (${response.status})`);
  const parsed = parseUsageCostSummary(await response.json());
  if (!parsed) throw new Error(`Invalid cost summary for ${source}`);
  return parsed;
}

/**
 * @param state Current cost store state
 * @return Cost metrics of the visible summary, or an empty selection
 */
export function costMetricsOf(state: UsageCostState): QuickPanelCostMetrics {
  return buildQuickPanelCostMetrics(state.summary);
}
