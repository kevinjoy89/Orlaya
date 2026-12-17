// Panel-side notification driver for the quick panel.
//
// The panel only ever reports "kind X reached level Y, and this is what I
// observed for every kind". The shell owns the copy, the permission and the
// deduplication, so a bug here can at most mis-report a kind - it cannot put a
// credential or a raw error on the lock screen.
//
// The driver is a plain class (not a hook) so the wiring can be tested without
// React: the panel calls `observe()` after each refresh and the driver decides
// whether an escalation happened and what to send.
import { describe, expect, it } from "vitest";
import {
  createAlertNotifier,
  type AlertNotifyBridge,
} from "@/panel/pages/quick-panel/alerts/alertNotifier";
import type { AlertInputs } from "@/panel/pages/quick-panel/alerts/levels";

function inputs(overrides: Partial<AlertInputs> = {}): AlertInputs {
  return {
    sessionStatus: "ready",
    refreshError: false,
    routing: { consecutiveFailures: 0, successRate: 1, totalCount: 10 },
    quota: { worstLevel: "normal", watchedCount: 2 },
    ...overrides,
  };
}

function bridge(overrides: Partial<AlertNotifyBridge> = {}): AlertNotifyBridge {
  return {
    preference: () => Promise.resolve({ enabled: true, permissionAsked: true, permission: "granted" }),
    requestPermission: () =>
      Promise.resolve({ enabled: true, permissionAsked: true, permission: "granted" }),
    alert: (request) => Promise.resolve({ outcome: "sent", permission: "granted", request }),
    ...overrides,
  };
}

describe("alert notifier", () => {
  it("sends nothing while notifications are off", async () => {
    const sent: unknown[] = [];
    const notifier = createAlertNotifier({
      bridge: bridge({
        preference: () => Promise.resolve({ enabled: false, permissionAsked: false, permission: "granted" }),
        alert: (request) => {
          sent.push(request);
          return Promise.resolve({ outcome: "disabled", permission: "granted" });
        },
      }),
      locale: () => "en",
    });
    await notifier.observe(inputs({ sessionStatus: "offline" }));
    expect(sent).toEqual([]);
  });

  it("sends the escalated kind with the full observation", async () => {
    const sent: { kind: string; level: string; levels: { kind: string; level: string }[] }[] = [];
    const notifier = createAlertNotifier({
      bridge: bridge({
        alert: (request) => {
          sent.push(request as never);
          return Promise.resolve({ outcome: "sent", permission: "granted" });
        },
      }),
      locale: () => "en",
    });
    await notifier.observe(inputs({ quota: { worstLevel: "tight", watchedCount: 1 } }));
    expect(sent).toHaveLength(1);
    expect(sent[0].kind).toBe("quota");
    expect(sent[0].level).toBe("tight");
    // The full observation travels with the alert so the shell can re-arm a
    // kind that recovered in the same observation
    const quota = sent[0].levels.find((pair) => pair.kind === "quota");
    expect(quota?.level).toBe("tight");
  });

  it("does not repeat a notification for the same level", async () => {
    const sent: unknown[] = [];
    const notifier = createAlertNotifier({
      bridge: bridge({
        alert: (request) => {
          sent.push(request);
          return Promise.resolve({ outcome: "sent", permission: "granted" });
        },
      }),
      locale: () => "en",
    });
    const offline = inputs({ sessionStatus: "offline" });
    await notifier.observe(offline);
    await notifier.observe(offline);
    expect(sent).toHaveLength(1);
  });

  it("sends again after a recovery", async () => {
    const sent: unknown[] = [];
    const notifier = createAlertNotifier({
      bridge: bridge({
        alert: (request) => {
          sent.push(request);
          return Promise.resolve({ outcome: "sent", permission: "granted" });
        },
      }),
      locale: () => "en",
    });
    await notifier.observe(inputs({ sessionStatus: "offline" }));
    await notifier.observe(inputs());
    await notifier.observe(inputs({ sessionStatus: "offline" }));
    expect(sent).toHaveLength(2);
  });

  it("does not add a second provider query of its own", async () => {
    let reads = 0;
    const notifier = createAlertNotifier({
      bridge: bridge({
        preference: () => {
          reads += 1;
          return Promise.resolve({ enabled: true, permissionAsked: true, permission: "granted" });
        },
      }),
      locale: () => "en",
    });
    // Reading the preference once is enough; the observation loop must not
    // turn into a settings poll
    await notifier.observe(inputs());
    await notifier.observe(inputs());
    expect(reads).toBeLessThanOrEqual(1);
  });

  it("keeps the panel working when the bridge rejects", async () => {
    const notifier = createAlertNotifier({
      bridge: bridge({
        preference: () => Promise.reject(new Error("ipc unavailable")),
        alert: () => Promise.reject(new Error("ipc unavailable")),
      }),
      locale: () => "en",
    });
    await expect(notifier.observe(inputs({ sessionStatus: "offline" }))).resolves.toBeUndefined();
  });

  it("re-reads the preference when told, so a switch changed in the main window applies", async () => {
    let enabled = false;
    const sent: unknown[] = [];
    const notifier = createAlertNotifier({
      bridge: bridge({
        preference: () =>
          Promise.resolve({ enabled, permissionAsked: true, permission: "granted" }),
        alert: (request) => {
          sent.push(request);
          return Promise.resolve({ outcome: "sent", permission: "granted" });
        },
      }),
      locale: () => "en",
    });
    await notifier.observe(inputs({ sessionStatus: "offline" }));
    expect(sent).toHaveLength(0);
    expect(notifier.isEnabled()).toBe(false);

    // The user turns the switch on in the main window; the panel is told to
    // look again instead of polling the shell
    enabled = true;
    notifier.reloadPreference();
    await notifier.observe(inputs({ sessionStatus: "offline" }));
    expect(notifier.isEnabled()).toBe(true);
    expect(sent).toHaveLength(1);
  });

  it("asks for the permission once when it is enabled but never asked", async () => {
    let asks = 0;
    const notifier = createAlertNotifier({
      bridge: bridge({
        preference: () =>
          Promise.resolve({ enabled: true, permissionAsked: false, permission: "unknown" }),
        requestPermission: () => {
          asks += 1;
          return Promise.resolve({ enabled: true, permissionAsked: true, permission: "granted" });
        },
      }),
      locale: () => "en",
    });
    await notifier.observe(inputs({ sessionStatus: "offline" }));
    await notifier.observe(inputs({ sessionStatus: "offline" }));
    expect(asks).toBe(1);
  });
});
