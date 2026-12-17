// Alert level normalization for the quick panel.
//
// Every anomaly source the panel already observes (session probe, refresh
// controller, routing feed, quota watch scope) is reduced to one severity
// ladder per kind. The ladders are the only input of the notification
// escalation rule, so they are tested without React or the shell.
import { describe, expect, it } from "vitest";
import {
  ALERT_KINDS,
  computeAlertLevels,
  escalatedKinds,
  type AlertInputs,
} from "@/panel/pages/quick-panel/alerts/levels";

function healthyInputs(overrides: Partial<AlertInputs> = {}): AlertInputs {
  return {
    sessionStatus: "ready",
    refreshError: false,
    routing: { consecutiveFailures: 0, successRate: 1, totalCount: 10 },
    quota: { worstLevel: "normal", watchedCount: 2 },
    ...overrides,
  };
}

describe("alert level ladders", () => {
  it("keeps every kind at its normal level when nothing is wrong", () => {
    const levels = computeAlertLevels(healthyInputs());
    expect(levels).toEqual({
      gateway: "ok",
      auth: "ok",
      refresh: "ok",
      routing: "healthy",
      quota: "normal",
    });
  });

  it("maps a lost gateway session to offline and an expired login to expired", () => {
    expect(computeAlertLevels(healthyInputs({ sessionStatus: "offline" })).gateway).toBe("offline");
    expect(computeAlertLevels(healthyInputs({ sessionStatus: "locked" })).auth).toBe("expired");
    expect(computeAlertLevels(healthyInputs({ sessionStatus: "locked" })).gateway).toBe("ok");
    expect(computeAlertLevels(healthyInputs({ sessionStatus: "loading" })).gateway).toBe("ok");
  });

  it("maps a failed refresh to failed while a healthy refresh stays ok", () => {
    expect(computeAlertLevels(healthyInputs({ refreshError: true })).refresh).toBe("failed");
  });

  it("splits routing into healthy, degraded and failing from the failure ratio", () => {
    expect(
      computeAlertLevels(
        healthyInputs({ routing: { consecutiveFailures: 0, successRate: 1, totalCount: 20 } }),
      ).routing,
    ).toBe("healthy");
    expect(
      computeAlertLevels(
        healthyInputs({ routing: { consecutiveFailures: 2, successRate: 0.8, totalCount: 10 } }),
      ).routing,
    ).toBe("degraded");
    expect(
      computeAlertLevels(
        healthyInputs({ routing: { consecutiveFailures: 6, successRate: 0.4, totalCount: 10 } }),
      ).routing,
    ).toBe("failing");
    // No traffic at all is not a failure: an idle gateway must not alarm
    expect(
      computeAlertLevels(
        healthyInputs({ routing: { consecutiveFailures: 0, successRate: null, totalCount: 0 } }),
      ).routing,
    ).toBe("healthy");
  });

  it("passes the quota watch scope level through unchanged", () => {
    for (const level of ["normal", "attention", "tight", "depleted", "auth"] as const) {
      expect(computeAlertLevels(healthyInputs({ quota: { worstLevel: level, watchedCount: 1 } })).quota).toBe(
        level === "auth" ? "auth" : level,
      );
    }
    // An unknown percentage is never treated as an anomaly of its own
    expect(
      computeAlertLevels(healthyInputs({ quota: { worstLevel: "unknown", watchedCount: 1 } })).quota,
    ).toBe("normal");
  });
});

describe("escalation rule", () => {
  it("reports only kinds whose level rose", () => {
    const previous = computeAlertLevels(healthyInputs());
    const next = computeAlertLevels(
      healthyInputs({
        sessionStatus: "offline",
        quota: { worstLevel: "tight", watchedCount: 2 },
      }),
    );
    expect(escalatedKinds(previous, next)).toEqual(["gateway", "quota"]);
  });

  it("does not report a repeat at the same level", () => {
    const previous = computeAlertLevels(healthyInputs({ sessionStatus: "offline" }));
    const next = computeAlertLevels(healthyInputs({ sessionStatus: "offline" }));
    expect(escalatedKinds(previous, next)).toEqual([]);
  });

  it("does not report a recovery, and allows a new cycle after it", () => {
    const offline = computeAlertLevels(healthyInputs({ sessionStatus: "offline" }));
    const recovered = computeAlertLevels(healthyInputs());
    expect(escalatedKinds(offline, recovered)).toEqual([]);
    // Going offline again after recovering is a new cycle and must notify
    expect(escalatedKinds(recovered, offline)).toEqual(["gateway"]);
  });

  it("reports a further rise within the same anomaly as its own escalation", () => {
    const tight = computeAlertLevels(healthyInputs({ quota: { worstLevel: "tight", watchedCount: 1 } }));
    const depleted = computeAlertLevels(
      healthyInputs({ quota: { worstLevel: "depleted", watchedCount: 1 } }),
    );
    expect(escalatedKinds(tight, depleted)).toEqual(["quota"]);
    expect(escalatedKinds(depleted, tight)).toEqual([]);
  });

  it("covers every declared kind exactly once", () => {
    const previous = computeAlertLevels(healthyInputs());
    // The session probe answers with one status, so gateway and auth cannot
    // both be at their worst at the same time; take the union of both
    const worst = (status: "offline" | "locked") =>
      escalatedKinds(
        previous,
        computeAlertLevels(
          healthyInputs({
            sessionStatus: status,
            refreshError: true,
            routing: { consecutiveFailures: 10, successRate: 0, totalCount: 10 },
            quota: { worstLevel: "depleted", watchedCount: 1 },
          }),
        ),
      );
    const escalated = [...new Set([...worst("offline"), ...worst("locked")])];
    expect(escalated).toHaveLength(ALERT_KINDS.length);
    expect(escalated.sort()).toEqual([...ALERT_KINDS].sort());
  });
});

it("alerts on two consecutive failures even with a high period success rate", () => {
  const routing = { consecutiveFailures: 2, successRate: 0.98, totalCount: 100 };
  expect(computeAlertLevels(healthyInputs({ routing })).routing).toBe("degraded");
  expect(computeAlertLevels(healthyInputs({
    routing: { consecutiveFailures: 1, successRate: 0, totalCount: 1 },
  })).routing).toBe("healthy");
});
