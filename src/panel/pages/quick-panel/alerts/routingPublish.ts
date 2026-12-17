// Routing failure summary published by the routing tab for the anomaly hints.
//
// The routing feed closes when its tab is left, so the panel root cannot read it
// directly. The tab publishes only the three counters the hints need, and the
// root reads them. This mirrors the quota watch snapshot: the publisher is the
// tab that was already fetching, so enabling notifications never starts a
// second routing collection.
import type { QuickPanelRoutingSnapshot } from "@/shared/quickPanel/routing";

/** Window event fired whenever the routing tab publishes new counters */
export const ROUTING_ALERTS_EVENT = "orlaya:quick-panel-routing-alerts";

/** The counters the anomaly hints need from the routing feed */
export interface RoutingAlertsSnapshot {
  /** Current streak, independent of the period failure total */
  consecutiveFailures: number;
  /** Final success ratio (0..1); null when the period has no requests */
  successRate: number | null;
  totalCount: number;
}

let latest: RoutingAlertsSnapshot | null = null;

/**
 * Reduce a routing snapshot to the counters the hints need and publish them.
 *
 * @param snapshot Latest routing snapshot from the feed
 * @param dispatch Event dispatcher, injectable for tests
 * @return The published counters
 */
export function publishRoutingAlerts(
  snapshot: QuickPanelRoutingSnapshot,
  dispatch: (name: string) => void = (name) => {
    if (typeof window !== "undefined") window.dispatchEvent(new Event(name));
  },
): RoutingAlertsSnapshot {
  const period = snapshot.period;
  return publishRoutingCounters(
    {
      consecutiveFailures: period.consecutiveFailures ?? 0,
      // An unknown ratio stays null: a period without requests is not a 0% rate
      successRate: typeof period.successRate === "number" ? period.successRate : null,
      totalCount: period.totalCount,
    },
    dispatch,
  );
}

/**
 * Publish already-reduced counters.
 *
 * @param counters Counters to publish
 * @param dispatch Event dispatcher, injectable for tests
 * @return The published counters
 */
export function publishRoutingCounters(
  counters: RoutingAlertsSnapshot,
  dispatch: (name: string) => void = (name) => {
    if (typeof window !== "undefined") window.dispatchEvent(new Event(name));
  },
): RoutingAlertsSnapshot {
  latest = {
    consecutiveFailures: counters.consecutiveFailures,
    successRate: typeof counters.successRate === "number" ? counters.successRate : null,
    totalCount: counters.totalCount,
  };
  dispatch(ROUTING_ALERTS_EVENT);
  return latest;
}

/**
 * Read the counters the routing tab last published.
 *
 * @return The last published counters, or null before the routing tab ran
 */
export function readRoutingAlerts(): RoutingAlertsSnapshot | null {
  return latest;
}

/**
 * Clear the published counters, used when the session locks so no stale
 * failure summary survives a signed-out panel.
 */
export function clearRoutingAlerts(): void {
  latest = null;
}
