// Routing failure summary published by the routing tab.
//
// The routing feed lives inside the routing tab and closes when the tab is left,
// so the panel root cannot read it directly. The tab therefore publishes only
// the counters the anomaly hints need - failure count, final success ratio and
// total - and the root reads them. This is the same pattern the quota tab uses
// for its watch snapshot, and it is what keeps "enabling notifications never
// starts a second routing or quota collection" true: the publisher is the tab
// that was already fetching.
import { describe, expect, it } from "vitest";
import {
  ROUTING_ALERTS_EVENT,
  clearRoutingAlerts,
  publishRoutingAlerts,
  publishRoutingCounters,
  readRoutingAlerts,
  type RoutingAlertsSnapshot,
} from "@/panel/pages/quick-panel/alerts/routingPublish";
import type { QuickPanelRoutingSnapshot } from "@/shared/quickPanel/routing";

function snapshot(failureCount: number, successCount: number): QuickPanelRoutingSnapshot {
  const totalCount = failureCount + successCount;
  return {
    gateway: { port: 20128, apiBaseUrl: "http://127.0.0.1:20128/v1" },
    observedAt: "2026-12-17T00:00:00.000Z",
    inFlight: { total: 0, requests: [] },
    period: {
      period: "day",
      mode: "calendar",
      startMs: null,
      endMs: null,
      successCount,
      failureCount,
      consecutiveFailures: failureCount,
      totalCount,
      successRate: totalCount === 0 ? null : successCount / totalCount,
    },
    recent: [],
  };
}

describe("routing alert snapshot", () => {
  it("reduces the routing snapshot to the three counters the hints need", () => {
    const reduced = publishRoutingAlerts(snapshot(3, 7), () => {});
    expect(reduced).toEqual({ consecutiveFailures: 3, successRate: 0.7, totalCount: 10 });
  });

  it("keeps an unknown success rate unknown instead of inventing zero", () => {
    const reduced = publishRoutingAlerts(snapshot(0, 0), () => {});
    expect(reduced.successRate).toBeNull();
    expect(reduced.totalCount).toBe(0);
  });

  it("dispatches the shared event so the panel root picks the value up", () => {
    const dispatched: string[] = [];
    publishRoutingAlerts(snapshot(1, 1), (name) => {
      dispatched.push(name);
    });
    expect(dispatched).toEqual([ROUTING_ALERTS_EVENT]);
  });

  it("reads back what was published, and null before anything is published", () => {
    clearRoutingAlerts();
    expect(readRoutingAlerts()).toBeNull();
    const value: RoutingAlertsSnapshot = { consecutiveFailures: 2, successRate: 0.8, totalCount: 10 };
    publishRoutingCounters(value, () => {});
    expect(readRoutingAlerts()).toEqual(value);
    // Locking the session drops the summary so a signed-out panel shows nothing
    clearRoutingAlerts();
    expect(readRoutingAlerts()).toBeNull();
  });
});

it("reports a current failure streak independently of the period total", () => {
  const data = snapshot(8, 92);
  data.period.consecutiveFailures = 2;
  expect(publishRoutingAlerts(data, () => {}).consecutiveFailures).toBe(2);
  data.period.consecutiveFailures = 0;
  expect(publishRoutingAlerts(data, () => {}).consecutiveFailures).toBe(0);
});
