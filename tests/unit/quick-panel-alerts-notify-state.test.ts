// Notification deduplication and recovery cycles for the quick panel.
//
// A notification is only allowed when a kind rises above the highest level it
// already notified for. That single rule produces all the behaviour the issue
// asks for: same-level repeats stay silent, a further rise inside the same
// anomaly notifies once more, and returning to the baseline clears the memory
// so a later anomaly starts a new cycle.
import { describe, expect, it } from "vitest";
import {
  createAlertNotifyState,
  planAlertNotifications,
  recordAlertNotification,
  type AlertNotifyState,
} from "@/panel/pages/quick-panel/alerts/notifyState";
import type { AlertLevels } from "@/panel/pages/quick-panel/alerts/levels";

function levels(overrides: Partial<AlertLevels> = {}): AlertLevels {
  return {
    gateway: "ok",
    auth: "ok",
    refresh: "ok",
    routing: "healthy",
    quota: "normal",
    ...overrides,
  };
}

function notify(state: AlertNotifyState, next: AlertLevels) {
  const plan = planAlertNotifications(state, next);
  const applied = recordAlertNotification(state, plan, next);
  return { plan, state: applied };
}

describe("notification planning", () => {
  it("does not notify while every kind sits at its baseline", () => {
    const state = createAlertNotifyState();
    expect(planAlertNotifications(state, levels())).toEqual([]);
  });

  it("notifies once on a rise and stays silent on the same level", () => {
    const first = notify(createAlertNotifyState(), levels({ gateway: "offline" }));
    expect(first.plan.map((item) => item.kind)).toEqual(["gateway"]);

    const repeat = notify(first.state, levels({ gateway: "offline" }));
    expect(repeat.plan).toEqual([]);
  });

  it("notifies again when a kind rises further inside the same anomaly", () => {
    const tight = notify(createAlertNotifyState(), levels({ quota: "tight" }));
    expect(tight.plan.map((item) => item.level)).toEqual(["tight"]);

    const depleted = notify(tight.state, levels({ quota: "depleted" }));
    expect(depleted.plan.map((item) => item.kind)).toEqual(["quota"]);
    expect(depleted.plan.map((item) => item.level)).toEqual(["depleted"]);
  });

  it("re-arms a kind after it returns to its baseline", () => {
    const offline = notify(createAlertNotifyState(), levels({ gateway: "offline" }));
    const recovered = notify(offline.state, levels());
    expect(recovered.plan).toEqual([]);

    const again = notify(recovered.state, levels({ gateway: "offline" }));
    expect(again.plan.map((item) => item.kind)).toEqual(["gateway"]);
  });

  it("never re-notifies a level it already notified for within one cycle", () => {
    // tight -> depleted -> tight must not notify on the way back down
    const tight = notify(createAlertNotifyState(), levels({ quota: "tight" }));
    const depleted = notify(tight.state, levels({ quota: "depleted" }));
    const back = notify(depleted.state, levels({ quota: "tight" }));
    expect(back.plan).toEqual([]);
  });

  it("reports several kinds in display order and keeps the highest notified level", () => {
    const { plan, state } = notify(
      createAlertNotifyState(),
      levels({ gateway: "offline", quota: "attention", routing: "failing" }),
    );
    expect(plan.map((item) => item.kind)).toEqual(["gateway", "routing", "quota"]);
    expect(state.notified.gateway).toBe("offline");
    expect(state.notified.routing).toBe("failing");
    expect(state.notified.quota).toBe("attention");
  });

  it("keeps the state immutable", () => {
    const state = createAlertNotifyState();
    const plan = planAlertNotifications(state, levels({ auth: "expired" }));
    recordAlertNotification(state, plan, levels({ auth: "expired" }));
    expect(state.notified).toEqual({});
  });
});
