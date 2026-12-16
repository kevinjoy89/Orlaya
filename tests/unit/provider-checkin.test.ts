/**
 * Daily check-in scheduler.
 *
 * The scheduler must claim at most once per connection per day, record the
 * outcome on the connection, and stop retrying a connection whose dashboard
 * token has expired.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

vi.mock("engine/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

const CONN = {
  id: "conn-1",
  provider: "xingchiapi",
  providerSpecificData: { accessToken: "jwt" },
};

function makeDeps(overrides: Record<string, unknown> = {}) {
  return {
    getProviderConnections: vi.fn(async (filter: any = {}) =>
      !filter?.provider || filter.provider === "xingchiapi" ? [CONN] : [],
    ),
    updateProviderConnection: vi.fn(async () => ({})),
    checkin: vi.fn(async () => ({ ok: true, message: "签到成功" })),
    checkinFuntoken: vi.fn(async () => ({ ok: true, message: "Checked in today" })),
    resolveConnectionProxyConfig: vi.fn(async () => null),
    now: () => new Date("2026-11-27T10:00:00+08:00"),
    ...overrides,
  } as any;
}

describe("runCheckinTick", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.resetModules(); });

  it("checks in once and records the day on the connection", async () => {
    const deps = makeDeps();
    const { runCheckinTick } = await import("@/server/quota/providerCheckin");
    const summary = await runCheckinTick(deps, { running: false, interval: null });

    expect(deps.checkin).toHaveBeenCalledTimes(1);
    expect(summary.checkedIn).toEqual(["conn-1"]);

    const [, patch] = deps.updateProviderConnection.mock.calls[0];
    expect(patch.providerSpecificData.lastCheckinDate).toBe("2026-11-27");
    expect(patch.providerSpecificData.lastCheckinOk).toBe(true);
    expect(patch.providerSpecificData.accessToken).toBe("jwt");
  });

  it("does nothing for a connection already checked in today", async () => {
    const deps = makeDeps({
      getProviderConnections: vi.fn(async (filter: any = {}) =>
        filter?.provider === "xingchiapi"
          ? [{ ...CONN, providerSpecificData: { accessToken: "jwt", lastCheckinDate: "2026-11-27" } }]
          : [],
      ),
    });
    const { runCheckinTick } = await import("@/server/quota/providerCheckin");
    const summary = await runCheckinTick(deps, { running: false, interval: null });

    expect(deps.checkin).not.toHaveBeenCalled();
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
    expect(summary.alreadyDone).toBe(1);
  });

  it("skips check-in when the user disabled it or there is no token", async () => {
    const deps = makeDeps({
      getProviderConnections: vi.fn(async (filter: any = {}) =>
        filter?.provider === "xingchiapi"
          ? [
              { ...CONN, id: "off", providerSpecificData: { accessToken: "jwt", checkinEnabled: false } },
              { ...CONN, id: "no-token", providerSpecificData: {} },
            ]
          : [],
      ),
    });
    const { runCheckinTick } = await import("@/server/quota/providerCheckin");
    await runCheckinTick(deps, { running: false, interval: null });

    expect(deps.checkin).not.toHaveBeenCalled();
  });

  it("records an expired token once instead of retrying it every tick", async () => {
    const deps = makeDeps({
      checkin: vi.fn(async () => ({ ok: false, message: "令牌已失效", authError: true })),
    });
    const { runCheckinTick } = await import("@/server/quota/providerCheckin");
    const summary = await runCheckinTick(deps, { running: false, interval: null });

    expect(summary.failed).toBe(1);
    const [, patch] = deps.updateProviderConnection.mock.calls[0];
    expect(patch.providerSpecificData.lastCheckinOk).toBe(false);
    expect(patch.providerSpecificData.lastCheckinMessage).toBe("令牌已失效");
  });

  it("does not record a day when the request failed for another reason", async () => {
    const deps = makeDeps({
      checkin: vi.fn(async () => ({ ok: false, message: "网络错误" })),
    });
    const { runCheckinTick } = await import("@/server/quota/providerCheckin");
    await runCheckinTick(deps, { running: false, interval: null });

    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("never overlaps two ticks", async () => {
    const deps = makeDeps();
    const { runCheckinTick } = await import("@/server/quota/providerCheckin");
    const summary = await runCheckinTick(deps, { running: true, interval: null });

    expect(summary.skipped).toBe("busy");
    expect(deps.getProviderConnections).not.toHaveBeenCalled();
  });

  it("preserves a newly linked token instead of overwriting it with an in-flight auth error", async () => {
    let calls = 0;
    const deps = makeDeps({
      getProviderConnectionById: vi.fn(async () => {
        calls += 1;
        // First read sees old token before check-in; post-checkin read sees newly linked token
        return calls === 1
          ? { ...CONN, isActive: true, providerSpecificData: { accessToken: "old-jwt" } }
          : { ...CONN, isActive: true, providerSpecificData: { accessToken: "new-jwt", extraField: 1 } };
      }),
      checkin: vi.fn(async () => ({ ok: false, message: "令牌已失效", authError: true })),
    });
    const { runCheckinTick } = await import("@/server/quota/providerCheckin");
    const summary = await runCheckinTick(deps, { running: false, interval: null });

    expect(summary.failed).toBe(1);
    expect(deps.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("merges latest providerSpecificData on writeback so concurrent edits survive", async () => {
    let calls = 0;
    const deps = makeDeps({
      getProviderConnectionById: vi.fn(async () => {
        calls += 1;
        return calls === 1
          ? { ...CONN, isActive: true, providerSpecificData: { accessToken: "jwt" } }
          : { ...CONN, isActive: true, providerSpecificData: { accessToken: "jwt", customNote: "keep" } };
      }),
    });
    const { runCheckinTick } = await import("@/server/quota/providerCheckin");
    await runCheckinTick(deps, { running: false, interval: null });

    const [, patch] = deps.updateProviderConnection.mock.calls[0];
    expect(patch.providerSpecificData.customNote).toBe("keep");
    expect(patch.providerSpecificData.lastCheckinOk).toBe(true);
  });

  it("serializes concurrent operations on the same connection id", async () => {
    const { withConnectionCheckinLock } = await import("@/server/quota/providerCheckin");
    const order: string[] = [];
    const first = withConnectionCheckinLock("conn-lock", async () => {
      order.push("start-1");
      await new Promise((r) => setTimeout(r, 20));
      order.push("end-1");
    });
    const second = withConnectionCheckinLock("conn-lock", async () => {
      order.push("start-2");
      order.push("end-2");
    });
    await Promise.all([first, second]);
    expect(order).toEqual(["start-1", "end-1", "start-2", "end-2"]);
  });

  it("checks in FunTokenAPI accounts and persists rotated credentials even when check-in is closed", async () => {
    const funConn = {
      id: "fun-1",
      provider: "funtoken-api",
      isActive: true,
      providerSpecificData: { accessToken: "at-old", refreshToken: "rt-old", funtokenUserId: "34" },
    };
    const deps = makeDeps({
      getProviderConnections: vi.fn(async (filter: any = {}) =>
        filter?.provider === "funtoken-api" ? [funConn] : [],
      ),
      getProviderConnectionById: vi.fn(async () => funConn),
      checkinFuntoken: vi.fn(async () => ({
        ok: false,
        checkinDisabled: true,
        message: "本月还没有充值，充值任意金额（不低于 5 元）后，本月内可随时签到。",
        updatedCredentials: { accessToken: "at-new", refreshToken: "rt-new", funtokenDeviceId: "dev-1" },
      })),
    });

    const { runCheckinTick } = await import("@/server/quota/providerCheckin");
    const summary = await runCheckinTick(deps, { running: false, interval: null });

    expect(summary.failed).toBe(1);
    const [, patch] = deps.updateProviderConnection.mock.calls[0];
    expect(patch.providerSpecificData.accessToken).toBe("at-new");
    expect(patch.providerSpecificData.refreshToken).toBe("rt-new");
    expect(patch.providerSpecificData.funtokenDeviceId).toBe("dev-1");
    expect(patch.providerSpecificData.lastCheckinDate).toBeUndefined();
  });

  it("checks in OpenMinds accounts when claimable and skips locking today when balance is already full", async () => {
    const omConn = {
      id: "om-1",
      provider: "openminds",
      isActive: true,
      providerSpecificData: { accessToken: "om-jwt", openmindsUserId: "2863" },
    };

    const fullDeps = makeDeps({
      getProviderConnections: vi.fn(async (filter: any = {}) =>
        filter?.provider === "openminds" ? [omConn] : [],
      ),
      getProviderConnectionById: vi.fn(async () => omConn),
      checkinOpenMinds: vi.fn(async () => ({
        ok: false,
        balanceFull: true,
        message: "Balance is already full; spend some quota first",
      })),
    });

    const { runCheckinTick } = await import("@/server/quota/providerCheckin");
    const fullSummary = await runCheckinTick(fullDeps, { running: false, interval: null });
    expect(fullSummary.failed).toBe(1);
    expect(fullDeps.updateProviderConnection).not.toHaveBeenCalled();

    const okDeps = makeDeps({
      getProviderConnections: vi.fn(async (filter: any = {}) =>
        filter?.provider === "openminds" ? [omConn] : [],
      ),
      getProviderConnectionById: vi.fn(async () => omConn),
      checkinOpenMinds: vi.fn(async () => ({
        ok: true,
        amount: 2.38,
        message: "Claimed $2.38",
      })),
    });
    const okSummary = await runCheckinTick(okDeps, { running: false, interval: null });
    expect(okSummary.checkedIn).toEqual(["om-1"]);
    const [, patch] = okDeps.updateProviderConnection.mock.calls[0];
    expect(patch.providerSpecificData.lastCheckinDate).toBe("2026-11-27");
    expect(patch.providerSpecificData.lastCheckinOk).toBe(true);
    expect(patch.providerSpecificData.lastCheckinMessage).toBe("Claimed $2.38");
  });
});
