import { describe, it, expect, vi } from "vitest";
import {
  QUICK_PANEL_REFRESH_MS,
  classifyAuthStatus,
  nextRefreshDelay,
  probeQuickPanel,
  reduceQuickPanelState,
  reportQuickPanelState,
  stateHash,
} from "@/panel/pages/quick-panel/session";

describe("quick panel session probe", () => {
  it("treats an authenticated session as ready", () => {
    expect(classifyAuthStatus({ authenticated: true, requireLogin: true })).toBe("ready");
  });

  it("treats disabled login as ready without a session", () => {
    expect(classifyAuthStatus({ authenticated: false, requireLogin: false })).toBe("ready");
  });

  it("treats a missing session as locked when login is required", () => {
    expect(classifyAuthStatus({ authenticated: false, requireLogin: true })).toBe("locked");
    expect(classifyAuthStatus({ authenticated: false })).toBe("locked");
    expect(classifyAuthStatus(null)).toBe("locked");
  });

  it("probes the same-origin auth status without caching", async () => {
    const calls: Array<[string, any]> = [];
    const fetchImpl = vi.fn(async (url: string, init: any) => {
      calls.push([url, init]);
      return { ok: true, json: async () => ({ authenticated: true, requireLogin: true }) };
    });
    const result = await probeQuickPanel(fetchImpl as any);
    expect(result).toMatchObject({ status: "ready" });
    expect(result.identity).toMatch(/^user:/);
    expect(calls[0][0]).toBe("/api/auth/status");
    expect(calls[0][1].cache).toBe("no-store");
    expect(calls[0][1].credentials).toBe("same-origin");
  });

  it("reports locked for a signed-out session", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      json: async () => ({ authenticated: false, requireLogin: true }),
    }));
    await expect(probeQuickPanel(fetchImpl as any)).resolves.toMatchObject({ status: "locked" });
  });

  it("reports offline when the gateway cannot be reached", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    await expect(probeQuickPanel(fetchImpl as any)).resolves.toMatchObject({ status: "offline" });
  });

  it("reports offline for a non-ok or unreadable gateway answer", async () => {
    const notOk = vi.fn(async () => ({ ok: false, json: async () => ({}) }));
    await expect(probeQuickPanel(notOk as any)).resolves.toMatchObject({ status: "offline" });
    const broken = vi.fn(async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError("bad json");
      },
    }));
    await expect(probeQuickPanel(broken as any)).resolves.toMatchObject({ status: "offline" });
  });
});

describe("quick panel data lifecycle", () => {
  const populated = { status: "ready" as const, data: { tokens: 1234 } };

  it("keeps ready data while the session stays valid", () => {
    expect(reduceQuickPanelState(populated, { status: "ready" })).toEqual(populated);
  });

  it("clears sensitive data as soon as the session expires", () => {
    expect(reduceQuickPanelState(populated, { status: "locked" })).toEqual({
      status: "locked",
      data: null,
    });
  });

  it("clears stale data when the gateway goes offline", () => {
    expect(reduceQuickPanelState(populated, { status: "offline" })).toEqual({
      status: "offline",
      data: null,
    });
  });

  it("adopts fresh data on a successful probe", () => {
    const fresh = { tokens: 99 };
    expect(
      reduceQuickPanelState(populated, { status: "ready" }, fresh),
    ).toEqual({ status: "ready", data: fresh });
  });

  it("only schedules refreshes while the panel is visible", () => {
    expect(QUICK_PANEL_REFRESH_MS).toBe(30000);
    expect(nextRefreshDelay(false)).toBeNull();
    expect(nextRefreshDelay(true)).toBe(QUICK_PANEL_REFRESH_MS);
  });
});

describe("quick panel observable state", () => {
  it("reports only the status through the URL fragment", () => {
    const replaceState = vi.fn();
    const win = {
      history: { replaceState, state: { keep: true } },
      location: { pathname: "/quick-panel", search: "?x=1" },
    };
    reportQuickPanelState("locked", win as any);
    expect(replaceState).toHaveBeenCalledWith(
      { keep: true },
      "",
      "/quick-panel?x=1#state=locked",
    );
    expect(stateHash("ready")).toBe("#state=ready");
  });

  it("never lets a report failure break the panel", () => {
    const win = {
      history: {
        replaceState: () => {
          throw new Error("blocked");
        },
      },
      location: { pathname: "/quick-panel", search: "" },
    };
    expect(() => reportQuickPanelState("offline", win as any)).not.toThrow();
  });
});
