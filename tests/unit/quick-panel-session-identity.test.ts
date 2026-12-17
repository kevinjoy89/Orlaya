// The panel cache is only reusable within one account, so the session probe has
// to publish the account identity it observed instead of a placeholder.
import { describe, it, expect, vi } from "vitest";
import { probeQuickPanel } from "@/panel/pages/quick-panel/session";
import { CACHE_IDENTITY_ANONYMOUS, CACHE_IDENTITY_LOCKED } from "@/panel/pages/quick-panel/refresh/cache";

const answer = (payload: unknown) =>
  vi.fn(async () => ({ ok: true, json: async () => payload }));

describe("session probe identity", () => {
  it("reports the signed-in account identity alongside the ready status", async () => {
    const result = await probeQuickPanel(
      answer({ authenticated: true, requireLogin: true, displayName: "Wei", loginMethod: "Password" }) as any,
    );
    expect(result.status).toBe("ready");
    expect(result.identity).toMatch(/^user:/);
    expect(result.identity).not.toContain("Wei");
  });

  it("gives two different accounts two different identities", async () => {
    const first = await probeQuickPanel(
      answer({ authenticated: true, displayName: "Wei" }) as any,
    );
    const second = await probeQuickPanel(
      answer({ authenticated: true, displayName: "Someone else" }) as any,
    );
    expect(first.identity).not.toBe(second.identity);
  });

  it("reports the locked identity for a signed-out session and the anonymous one when login is off", async () => {
    const locked = await probeQuickPanel(
      answer({ authenticated: false, requireLogin: true }) as any,
    );
    expect(locked).toEqual({ status: "locked", identity: CACHE_IDENTITY_LOCKED });
    const anonymous = await probeQuickPanel(
      answer({ authenticated: false, requireLogin: false }) as any,
    );
    expect(anonymous).toEqual({ status: "ready", identity: CACHE_IDENTITY_ANONYMOUS });
  });

  it("reports the locked identity when the probe cannot reach the gateway", async () => {
    const failing = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const result = await probeQuickPanel(failing as any);
    expect(result.status).toBe("offline");
    // Nothing proves which account the stale data belonged to, so no cache entry
    // may be reused until a successful probe names the account again
    expect(result.identity).toBe(CACHE_IDENTITY_LOCKED);
  });
});
