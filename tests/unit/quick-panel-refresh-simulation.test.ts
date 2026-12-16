// Behavioural simulation of the quick panel refresh experience.
//
// This suite drives the real overview store and the real refresh controller
// with a fake clock, fake timers, deferred network answers and injected
// failures, and asserts what the user can observe: visible data, request
// counts, failure recovery, identity switching and behaviour while hidden.
import { describe, it, expect, vi } from "vitest";
import { createPanelCache } from "@/panel/pages/quick-panel/refresh/cache";
import { createRefreshController } from "@/panel/pages/quick-panel/refresh/refreshController";
import { parseTraySummary, type TraySummary } from "@/panel/pages/quick-panel/overview";
import { createUsageOverviewStore } from "@/panel/pages/quick-panel/overviewStore";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function summary(prompt: number, requests = 1): TraySummary {
  return parseTraySummary({
    day: { requests, prompt, completion: 0, cached: 0, errors: 0 },
    week: { requests, prompt, completion: 0, cached: 0, errors: 0 },
    month: { requests, prompt, completion: 0, cached: 0, errors: 0 },
    year: { requests, prompt, completion: 0, cached: 0, errors: 0 },
    all: { requests, prompt, completion: 0, cached: 0, errors: 0 },
  })!;
}

/** Deterministic clock plus a manual interval queue shared by every controller. */
function createScenario() {
  let clock = Date.parse("2026-12-17T10:00:00.000Z");
  const intervals: Array<{ fn: () => void; ms: number; cleared: boolean }> = [];
  const timer = {
    setInterval: (fn: () => void, ms: number) => {
      const entry = { fn, ms, cleared: false };
      intervals.push(entry);
      return entry;
    },
    clearInterval: (handle: unknown) => {
      if (handle) (handle as { cleared: boolean }).cleared = true;
    },
  };
  return {
    timer,
    now: () => clock,
    advance(ms: number) {
      clock += ms;
    },
    /** Fire every live interval whose period elapsed. */
    async tick(ms: number) {
      clock += ms;
      for (const interval of intervals) {
        if (!interval.cleared && interval.ms <= ms) interval.fn();
      }
      await flush();
    },
    liveIntervals: () => intervals.filter((interval) => !interval.cleared),
  };
}

function createOverview(
  scenario: ReturnType<typeof createScenario>,
  overrides: {
    fetchSummary?: (source: "gateway" | "local", signal?: AbortSignal) => Promise<TraySummary>;
    identity?: string;
    intervalMs?: number | null;
    cache?: ReturnType<typeof createPanelCache<TraySummary>>;
  } = {},
) {
  const fetchSummary = vi.fn(overrides.fetchSummary ?? (async () => summary(100)));
  const store = createUsageOverviewStore({
    loadDefaults: async () => ({ source: "gateway", period: "day" }),
    fetchSummary: fetchSummary as any,
    cache: overrides.cache,
    identity: overrides.identity ?? "user:1",
    now: scenario.now,
    timer: scenario.timer,
    intervalMs: overrides.intervalMs,
  });
  return { store, fetchSummary };
}

describe("simulated time: the panel refreshes on the configured interval", () => {
  it("refetches every 30 seconds by default and every 15 seconds when configured", async () => {
    const scenario = createScenario();
    const first = createOverview(scenario);
    await first.store.activate();
    first.store.start();
    expect(first.fetchSummary).toHaveBeenCalledTimes(1);

    await scenario.tick(30000);
    expect(first.fetchSummary).toHaveBeenCalledTimes(2);
    await scenario.tick(30000);
    expect(first.fetchSummary).toHaveBeenCalledTimes(3);
    first.store.dispose();

    const fast = createOverview(scenario, { intervalMs: 15000 });
    await fast.store.activate();
    fast.store.start();
    const before = fast.fetchSummary.mock.calls.length;
    await scenario.tick(15000);
    expect(fast.fetchSummary.mock.calls.length).toBe(before + 1);
    fast.store.dispose();
  });

  it("never polls while auto refresh is off but still refreshes manually", async () => {
    const scenario = createScenario();
    const { store, fetchSummary } = createOverview(scenario, { intervalMs: null });
    await store.activate();
    store.start();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    await scenario.tick(120000);
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    await store.refresh();
    expect(fetchSummary).toHaveBeenCalledTimes(2);
    store.dispose();
  });
});

describe("simulated latency: concurrent gestures merge into one request", () => {
  it("shares one in-flight request between the tab, the footer and the timer", async () => {
    const scenario = createScenario();
    const pending = deferred<TraySummary>();
    const { store, fetchSummary } = createOverview(scenario, {
      fetchSummary: () => pending.promise,
    });
    const activation = store.activate();
    await flush();
    expect(fetchSummary).toHaveBeenCalledTimes(1);

    // A manual refresh, a reopen and a visibility refresh all arrive while the
    // first answer is still on the wire
    const manual = store.refresh();
    const reopen = store.reopen();
    await flush();
    expect(fetchSummary).toHaveBeenCalledTimes(1);

    pending.resolve(summary(180));
    await Promise.all([activation, manual, reopen]);
    expect(store.getState().summary?.day.tokens).toBe(180);
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    store.dispose();
  });

  it("drops a slow answer that lands after the filter changed", async () => {
    const scenario = createScenario();
    const gateway = deferred<TraySummary>();
    const local = deferred<TraySummary>();
    const { store, fetchSummary } = createOverview(scenario, {
      fetchSummary: (source) => (source === "gateway" ? gateway.promise : local.promise),
    });
    // The activation stays pending while the first answer is on the wire
    void store.activate();
    await flush();
    expect(fetchSummary.mock.calls[0][0]).toBe("gateway");

    store.selectSource("local");
    expect(fetchSummary.mock.calls[1][0]).toBe("local");
    local.resolve(summary(80));
    await flush();
    expect(store.getState()).toMatchObject({ source: "local", summarySource: "local" });
    expect(store.getState().summary?.day.tokens).toBe(80);

    gateway.resolve(summary(999));
    await flush();
    expect(store.getState().summary?.day.tokens).toBe(80);
    store.dispose();
  });
});

describe("simulated failures: the panel keeps the last good value", () => {
  it("keeps the visible value and the successful timestamp, then recovers", async () => {
    const scenario = createScenario();
    let fail = false;
    const { store } = createOverview(scenario, {
      fetchSummary: async () => {
        if (fail) throw new Error("gateway timeout");
        return summary(120);
      },
    });
    await store.activate();
    const goodTime = store.getState().updatedAt;
    expect(store.getState()).toMatchObject({ status: "ready", error: false });
    expect(goodTime).toBe(scenario.now());

    scenario.advance(30000);
    fail = true;
    await store.refresh();
    expect(store.getState()).toMatchObject({
      status: "ready",
      error: true,
      updatedAt: goodTime,
    });
    expect(store.getState().summary?.day.tokens).toBe(120);

    scenario.advance(30000);
    fail = false;
    await store.refresh();
    expect(store.getState()).toMatchObject({ status: "ready", error: false });
    expect(store.getState().updatedAt).toBe(scenario.now());
    store.dispose();
  });

  it("shows the error state only when the very first load fails", async () => {
    const scenario = createScenario();
    const { store } = createOverview(scenario, {
      fetchSummary: async () => {
        throw new Error("offline");
      },
    });
    await store.activate();
    expect(store.getState()).toMatchObject({
      status: "error",
      error: true,
      summary: null,
      updatedAt: null,
    });
    store.dispose();
  });
});

describe("simulated identity switch: cached data never crosses accounts", () => {
  it("reuses the cache only within one account and refetches after a switch", async () => {
    const scenario = createScenario();
    const cache = createPanelCache<TraySummary>();
    const fetchSummary = vi.fn(async () => summary(100));
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary,
      cache,
      identity: "user:1",
      now: scenario.now,
      timer: scenario.timer,
    });
    await store.activate();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(cache.size()).toBe(1);

    // Another account signs in: the visible value must disappear immediately
    store.setIdentity("user:2");
    expect(store.getState().summary).toBeNull();
    await flush();
    expect(fetchSummary).toHaveBeenCalledTimes(2);
    expect(store.getState().summary?.day.tokens).toBe(100);

    // Switching back reuses the first account's cache instead of refetching
    store.setIdentity("user:1");
    expect(store.getState().summary?.day.tokens).toBe(100);
    await flush();
    expect(fetchSummary).toHaveBeenCalledTimes(2);
    store.dispose();
  });

  it("clears visible data and cache when the session locks", async () => {
    const scenario = createScenario();
    const cache = createPanelCache<TraySummary>();
    const { store } = createOverview(scenario, { cache });
    await store.activate();
    expect(cache.size()).toBe(1);
    store.clear();
    expect(cache.size()).toBe(0);
    expect(store.getState()).toMatchObject({ summary: null, updatedAt: null });
    store.dispose();
  });
});

describe("simulated hidden window: no polling and no duplicated refresh", () => {
  it("stops every timer while hidden and resumes with exactly one on reopen", async () => {
    const scenario = createScenario();
    const { store, fetchSummary } = createOverview(scenario);
    await store.activate();
    store.start();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(scenario.liveIntervals()).toHaveLength(1);

    // Collapsed: the dedicated timer is gone and the clock passing changes nothing
    store.stop();
    expect(scenario.liveIntervals()).toHaveLength(0);
    await scenario.tick(300000);
    expect(fetchSummary).toHaveBeenCalledTimes(1);

    // Reopened twice in one gesture: one timer and at most one extra request
    store.start();
    store.start();
    expect(scenario.liveIntervals()).toHaveLength(1);
    await flush();
    expect(fetchSummary).toHaveBeenCalledTimes(2);
    await scenario.tick(30000);
    expect(fetchSummary).toHaveBeenCalledTimes(3);
    store.dispose();
  });

  it("stops the shared controller timers on lock and never resumes them", async () => {
    const scenario = createScenario();
    const controller = createRefreshController<number>({
      scope: "overview",
      cache: createPanelCache<number>(),
      identity: "user:1",
      fetchData: async () => 1,
      now: scenario.now,
      timer: scenario.timer,
    });
    controller.setFilters({ source: "gateway" });
    controller.start();
    expect(scenario.liveIntervals()).toHaveLength(1);
    controller.lock();
    expect(scenario.liveIntervals()).toHaveLength(0);
    controller.start();
    expect(scenario.liveIntervals()).toHaveLength(0);
    controller.dispose();
  });
});
