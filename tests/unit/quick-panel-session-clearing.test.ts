// Sign-out must clear every visible panel value immediately.
//
// The gateway answers /api/auth/status with 200 and authenticated:false, so a
// lock is a normal state transition rather than an error. This suite asserts
// that the overview store, the shared controller and the quota runtime all drop
// their data and their caches at that moment instead of waiting for a refetch.
import { describe, it, expect, vi } from "vitest";
import { createPanelCache } from "@/panel/pages/quick-panel/refresh/cache";
import { createRefreshController } from "@/panel/pages/quick-panel/refresh/refreshController";
import { parseTraySummary, type TraySummary } from "@/panel/pages/quick-panel/overview";
import { createUsageOverviewStore } from "@/panel/pages/quick-panel/overviewStore";
import { createQuotaRuntime } from "@/panel/pages/quick-panel/quota/runtime";
import { classifyAuthStatus, reduceQuickPanelState } from "@/panel/pages/quick-panel/session";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const summary = parseTraySummary({
  day: { requests: 1, prompt: 50, completion: 0, cached: 0, errors: 0 },
  week: { requests: 1, prompt: 50, completion: 0, cached: 0, errors: 0 },
  month: { requests: 1, prompt: 50, completion: 0, cached: 0, errors: 0 },
  year: { requests: 1, prompt: 50, completion: 0, cached: 0, errors: 0 },
  all: { requests: 1, prompt: 50, completion: 0, cached: 0, errors: 0 },
})!;

describe("sign-out clears the panel immediately", () => {
  it("classifies a signed-out answer as locked even though the probe succeeded", () => {
    expect(classifyAuthStatus({ authenticated: false, requireLogin: true })).toBe("locked");
    expect(
      reduceQuickPanelState({ status: "ready", data: { tokens: 10 } }, { status: "locked" }),
    ).toEqual({ status: "locked", data: null });
  });

  it("drops the overview value, the timestamp and the cache in one step", async () => {
    const cache = createPanelCache<TraySummary>();
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary: async () => summary,
      cache,
      identity: "user:1",
      now: () => 1000,
    });
    await store.activate();
    expect(store.getState()).toMatchObject({ summarySource: "gateway", updatedAt: 1000 });
    expect(cache.size()).toBe(1);

    store.clear();
    expect(store.getState()).toMatchObject({
      summary: null,
      summarySource: null,
      updatedAt: null,
      error: false,
    });
    expect(cache.size()).toBe(0);
    store.dispose();
  });

  it("locks the shared controller and refuses every later request", async () => {
    const cache = createPanelCache<number>();
    const fetchData = vi.fn(async () => 7);
    const controller = createRefreshController<number>({
      scope: "quota",
      cache,
      identity: "user:1",
      fetchData,
    });
    controller.setFilters({ view: "all" });
    await flush();
    expect(cache.size()).toBe(1);

    controller.lock();
    expect(controller.getState()).toMatchObject({ data: null, updatedAt: null, status: "locked" });
    expect(cache.size()).toBe(0);
    await controller.refresh();
    await controller.retry();
    expect(fetchData).toHaveBeenCalledTimes(1);
    controller.dispose();
  });

  it("clears the quota runtime accounts and its persisted cache", async () => {
    const writeCache = vi.fn();
    const runtime = createQuotaRuntime({
      fetchProviderConnections: async () => [
        { id: "claude-1", provider: "claude", authType: "oauth", name: "Work" } as any,
      ],
      fetchProviderQuota: async () => ({ quotas: {}, noteType: "none" }),
      publishTrayScope: async () => {},
      fetchLocalSnapshot: async () => ({ connections: [], quotaData: {} }),
      readWatchlist: async () => [],
      readPreferences: async () => ({ maskAccountInfo: true }),
      readCache: () => ({}),
      writeCache,
      now: () => 1000,
      intervalMs: 300000,
    });
    runtime.start();
    await flush();
    expect(runtime.getState().loaded).toBe(true);
    expect(runtime.getState().updatedAt).toBe(1000);

    runtime.clear();
    expect(runtime.getState()).toMatchObject({
      accounts: [],
      loaded: false,
      updatedAt: null,
      failed: false,
    });
    expect(writeCache).toHaveBeenLastCalledWith({});
    runtime.dispose();
  });
});

it.each(["preferences", "watchlist", "connections", "quota", "write"])(
  "clears cached accounts immediately on a gateway 401 during %s",
  async (stage) => {
    let denied = false;
    let read = 0;
    const onUnauthorized = vi.fn();
    const writeWatchSnapshot = vi.fn();
    const publishTrayScope = vi.fn(async () => {});
    const fetchImpl = vi.fn(async (url: string, init: RequestInit) => {
      const kind = init.method === "PATCH" ? "write" : url.includes("preferences")
        ? (++read % 2 ? "preferences" : "watchlist")
        : url.includes("connectionId") ? "quota" : "connections";
      if (denied && kind === stage) return Response.json({ error: "Unauthorized" }, { status: 401 });
      return Response.json({
        maskAccountInfo: true, quotaWatchlist: ["a"],
        connections: [{ id: "a", provider: "claude", authType: "oauth", name: "a***" }],
        quotas: [{ name: "session", remainingPercentage: 5 }],
      });
    });
    vi.stubGlobal("fetch", fetchImpl);
    const runtime = createQuotaRuntime({
      onUnauthorized, writeWatchSnapshot, publishTrayScope,
      now: () => denied ? 86_400_000 : 0,
      fetchLocalSnapshot: async () => ({ connections: [], quotaData: {} }),
    });
    try {
      runtime.start();
      await runtime.refresh();
      expect(runtime.getState().accounts).toHaveLength(1);
      denied = true;
      publishTrayScope.mockClear();
      if (stage === "write") await runtime.toggleStar("a");
      else await runtime.refresh();
      expect(onUnauthorized).toHaveBeenCalledTimes(1);
      expect(runtime.getState()).toMatchObject({ accounts: [], stars: [], updatedAt: null });
      expect(writeWatchSnapshot).toHaveBeenLastCalledWith([]);
      expect(publishTrayScope).not.toHaveBeenCalled();
    } finally {
      runtime.dispose();
      vi.unstubAllGlobals();
    }
  },
);

it("keeps old labels masked while a reopened quota tab awaits the new preferences", async () => {
  const pending = Promise.withResolvers<{ maskAccountInfo: boolean }>();
  const runtime = createQuotaRuntime({
    readPreferences: vi.fn().mockResolvedValueOnce({ maskAccountInfo: false }).mockReturnValue(pending.promise),
    readWatchlist: async () => [],
    fetchProviderConnections: async () => [{ id: "a", provider: "claude", authType: "oauth", name: "private@example.invalid" }],
    fetchProviderQuota: async () => ({ quotas: [] }),
    fetchLocalSnapshot: async () => ({ connections: [], quotaData: {} }),
    publishTrayScope: async () => {},
  });
  try {
    runtime.start();
    await runtime.refresh();
    expect(runtime.getState().maskAccountInfo).toBe(false);
    runtime.stop();
    runtime.start();
    expect(runtime.getState().maskAccountInfo).toBe(true);
    pending.resolve({ maskAccountInfo: true });
    await runtime.refresh();
    expect(runtime.getState().maskAccountInfo).toBe(true);
  } finally {
    runtime.dispose();
  }
});
