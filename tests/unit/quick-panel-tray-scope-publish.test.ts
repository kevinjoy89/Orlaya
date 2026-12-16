// Publishing the quota scope to the gateway.
//
// The menu bar shows the lowest remaining quota across the watch scope, but the
// gateway must not call a single provider to get it: the quick panel already
// computes the percentages, so it publishes them. This test pins the two things
// that can silently break the menu bar: the percentages must reach the gateway
// (not only browser storage), and the payload must stay free of account labels.
import { describe, expect, it, vi } from "vitest";
import {
  publishTrayWatchScope,
  TRAY_SCOPE_PATH,
} from "@/panel/pages/quick-panel/watchlist/publish";

function okResponse(body: unknown = { ok: true }) {
  return { ok: true, status: 200, json: async () => body } as unknown as Response;
}

describe("publishing the watch scope for the menu bar", () => {
  it("sends the percentages to the gateway", async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    await publishTrayWatchScope(
      [
        { id: "a", enabled: true, quotaCapable: true, source: "provider", worstPercent: 42, level: "normal" },
        { id: "b", enabled: false, quotaCapable: true, source: "provider", worstPercent: 8, level: "tight" },
      ],
      fetchImpl as unknown as typeof fetch,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(TRAY_SCOPE_PATH);
    expect(init.method).toBe("PUT");
    const body = JSON.parse(String(init.body));
    expect(body.entries).toEqual([
      { id: "a", enabled: true, quotaCapable: true, source: "provider", worstPercent: 42 },
      { id: "b", enabled: false, quotaCapable: true, source: "provider", worstPercent: 8 },
    ]);
  });

  it("never forwards account labels, provider names or raw quota rows", async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    await publishTrayWatchScope(
      [{
        id: "a", enabled: true, quotaCapable: true, source: "provider", worstPercent: 42, level: "normal",
        providerLabel: "Anthropic", accountLabel: "someone@example.com",
        windows: [{ name: "5h", remainingPercent: 42 }],
      }],
      fetchImpl as unknown as typeof fetch,
    );
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const raw = String(init.body);
    expect(raw).not.toContain("example.com");
    expect(raw).not.toContain("Anthropic");
    expect(raw).not.toContain("5h");
  });

  it("drops unusable entries instead of sending them", async () => {
    const fetchImpl = vi.fn(async () => okResponse());
    await publishTrayWatchScope(
      [
        { id: "", enabled: true, quotaCapable: true, source: "provider", worstPercent: 1 },
        { id: "b", enabled: "yes", quotaCapable: true, source: "provider", worstPercent: 1 },
        { id: "c", enabled: true, quotaCapable: true, source: "provider", worstPercent: Number.NaN },
        { id: "d", enabled: true, quotaCapable: true, source: "provider", worstPercent: null },
      ],
      fetchImpl as unknown as typeof fetch,
    );
    const [, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    const body = JSON.parse(String(init.body));
    expect(body.entries).toEqual([
      { id: "d", enabled: true, quotaCapable: true, source: "provider", worstPercent: null },
    ]);
  });

  it("a failed publish stays silent so the panel keeps working", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(
      publishTrayWatchScope(
        [{ id: "a", enabled: true, quotaCapable: true, source: "provider", worstPercent: 42 }],
        fetchImpl as unknown as typeof fetch,
      ),
    ).resolves.toBeUndefined();
  });
});

describe("the quota runtime publishes the scope it just refreshed", () => {
  it("calls the publisher with the refreshed accounts and keeps working when it fails", async () => {
    const { createQuotaRuntime } = await import("@/panel/pages/quick-panel/quota/runtime");
    const publishTrayScope = vi.fn(async () => {
      throw new Error("gateway down");
    });
    const runtime = createQuotaRuntime({
      fetchProviderConnections: vi.fn(async () => []),
      fetchProviderQuota: vi.fn(async () => ({})),
      fetchLocalSnapshot: vi.fn(async () => ({ connections: [], quotaData: {} })),
      readPreferences: vi.fn(async () => ({ maskAccountInfo: true })),
      readCache: vi.fn(() => ({})),
      writeCache: vi.fn(),
      readWatchlist: vi.fn(async () => []),
      writeWatchlist: vi.fn(async () => ({ ok: true, stars: [] })),
      writeWatchSnapshot: vi.fn(),
      publishTrayScope,
      now: () => Date.parse("2026-12-17T00:00:00.000Z"),
    } as any);
    // refresh() is a no-op until the runtime is started, exactly like the panel
    runtime.start();
    await runtime.refresh("manual");
    expect(publishTrayScope).toHaveBeenCalledTimes(1);
    const [items] = publishTrayScope.mock.calls[0] as unknown as [unknown[]];
    expect(Array.isArray(items)).toBe(true);
    // A failed publish must not surface as a failed refresh
    expect(runtime.getState().failed).toBe(false);
  });
});
