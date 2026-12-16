import { describe, it, expect, vi } from "vitest";
import { parseTraySummary, type TraySummary } from "@/panel/pages/quick-panel/overview";
import {
  createUsageOverviewStore,
  type UsageOverviewState,
} from "@/panel/pages/quick-panel/overviewStore";
import { createPanelCache } from "@/panel/pages/quick-panel/refresh/cache";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const makeSummary = (prompt: number): TraySummary =>
  parseTraySummary({
    day: { requests: 1, prompt, completion: 0, cached: 0, errors: 0 },
    week: { requests: 1, prompt, completion: 0, cached: 0, errors: 0 },
    month: { requests: 1, prompt, completion: 0, cached: 0, errors: 0 },
    year: { requests: 1, prompt, completion: 0, cached: 0, errors: 0 },
    all: { requests: 1, prompt, completion: 0, cached: 0, errors: 0 },
  })!;

describe("usage overview cache and freshness", () => {
  it("shows the cached summary of the same identity and source before refetching", async () => {
    const pending = deferred<TraySummary>();
    const cache = createPanelCache<TraySummary>();
    cache.write({ scope: "overview", identity: "user:1", filters: { source: "gateway" } }, makeSummary(150), 4200);
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary: () => pending.promise,
      cache,
      identity: "user:1",
    });

    const activation = store.activate();
    await flush();
    expect(store.getState()).toMatchObject({
      summarySource: "gateway",
      updatedAt: 4200,
      refreshing: true,
      status: "ready",
    });
    pending.resolve(makeSummary(180));
    await activation;
    expect(store.getState()).toMatchObject({ status: "ready", updatedAt: expect.any(Number) });
    expect(store.getState().summary?.day.tokens).toBe(180);
  });

  it("does not show a cached summary of another account", async () => {
    const pending = deferred<TraySummary>();
    const cache = createPanelCache<TraySummary>();
    cache.write({ scope: "overview", identity: "user:2", filters: { source: "gateway" } }, makeSummary(150), 4200);
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary: () => pending.promise,
      cache,
      identity: "user:1",
    });
    void store.activate();
    await flush();
    expect(store.getState()).toMatchObject({ summary: null, updatedAt: null, status: "loading" });
  });

  it("keeps the last successful time when a refresh fails", async () => {
    let attempt = 0;
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary: async () => {
        attempt += 1;
        if (attempt === 1) return makeSummary(150);
        throw new Error("offline");
      },
      now: () => 9000,
    });
    await store.activate();
    expect(store.getState()).toMatchObject({ status: "ready", updatedAt: 9000, error: false });
    await store.refresh();
    expect(store.getState()).toMatchObject({
      status: "ready",
      updatedAt: 9000,
      error: true,
    });
    expect(store.getState().summary?.day.tokens).toBe(150);
  });

  it("clears the cache of the signed-out account when the session locks", async () => {
    const cache = createPanelCache<TraySummary>();
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary: async () => makeSummary(150),
      cache,
      identity: "user:1",
      now: () => 1000,
    });
    await store.activate();
    expect(cache.size()).toBe(1);
    store.clear();
    expect(cache.size()).toBe(0);
    expect(store.getState()).toMatchObject({ summary: null, updatedAt: null });
  });

  it("coalesces a manual refresh with an in-flight fetch", async () => {
    const pending = deferred<TraySummary>();
    const fetchSummary = vi.fn(() => pending.promise);
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary,
    });
    const activation = store.activate();
    await flush();
    const manual = store.refresh();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    pending.resolve(makeSummary(150));
    await Promise.all([activation, manual]);
    expect(store.getState()).toMatchObject({ status: "ready" });
  });

  it("exposes a manual refresh that bypasses the auto refresh preference", async () => {
    const fetchSummary = vi.fn(async () => makeSummary(150));
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary,
    });
    await store.activate();
    const before = fetchSummary.mock.calls.length;
    store.setAutoRefresh(false);
    await store.refresh();
    expect(fetchSummary.mock.calls.length).toBe(before + 1);
  });
});

describe("usage overview reopen de-duplication", () => {
  it("does not refetch when the reused window is shown twice in a row", async () => {
    const fetchSummary = vi.fn(async () => makeSummary(150));
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary,
      now: () => 1000,
    });
    await store.activate();
    expect(fetchSummary).toHaveBeenCalledTimes(1);

    // The second shown event of one open gesture arrives right after the first
    await store.reopen();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(store.getState().summary?.day.tokens).toBe(150);
  });

  it("refetches on a later reopen once the visible value went stale", async () => {
    let clock = 1000;
    const fetchSummary = vi.fn(async () => makeSummary(150));
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary,
      now: () => clock,
    });
    await store.activate();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    clock += 60000;
    await store.reopen();
    expect(fetchSummary).toHaveBeenCalledTimes(2);
  });
});

describe("usage overview visibility lifecycle", () => {
  it("stops the visible polling loop when the panel is hidden", async () => {
    const fetchSummary = vi.fn(async () => makeSummary(150));
    const intervals: Array<{ cleared: boolean; fn: () => void }> = [];
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary,
      timer: {
        setInterval: (fn: () => void) => {
          const entry = { cleared: false, fn };
          intervals.push(entry);
          return entry;
        },
        clearInterval: (handle: unknown) => {
          (handle as { cleared: boolean }).cleared = true;
        },
      },
      intervalMs: 30000,
    });
    await store.activate();
    store.start();
    expect(intervals).toHaveLength(1);
    store.stop();
    expect(intervals[0].cleared).toBe(true);
    const calls = fetchSummary.mock.calls.length;
    intervals[0].fn();
    await flush();
    expect(fetchSummary.mock.calls.length).toBe(calls);
  });

  it("does not poll at all when auto refresh is disabled", async () => {
    const fetchSummary = vi.fn(async () => makeSummary(150));
    const setInterval = vi.fn();
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary,
      timer: { setInterval, clearInterval: () => {} },
      intervalMs: null,
    });
    await store.activate();
    store.start();
    expect(setInterval).not.toHaveBeenCalled();
  });

  it("applies a new interval without waiting for a restart", async () => {
    const fetchSummary = vi.fn(async () => makeSummary(150));
    const intervals: Array<{ ms: number; cleared: boolean }> = [];
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary,
      timer: {
        setInterval: (_fn: () => void, ms: number) => {
          const entry = { ms, cleared: false };
          intervals.push(entry);
          return entry;
        },
        clearInterval: (handle: unknown) => {
          (handle as { cleared: boolean }).cleared = true;
        },
      },
      intervalMs: 30000,
    });
    await store.activate();
    store.start();
    expect(intervals[0].ms).toBe(30000);
    store.setAutoRefresh(true, 60);
    expect(intervals[0].cleared).toBe(true);
    expect(intervals[1].ms).toBe(60000);
  });
});
