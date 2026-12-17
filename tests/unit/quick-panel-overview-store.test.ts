import { describe, it, expect, vi } from "vitest";
import { parseTraySummary, type TraySummary } from "@/panel/pages/quick-panel/overview";
import {
  createUsageOverviewStore,
  type UsageOverviewState,
} from "@/panel/pages/quick-panel/overviewStore";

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

const makeSummary = (prompt: number, errors = 0): TraySummary =>
  parseTraySummary({
    day: { requests: 1, prompt, completion: 0, cached: Math.floor(prompt / 5), errors },
    week: { requests: 2, prompt: 10, completion: 5, cached: 3, errors: 1 },
    month: { requests: 3, prompt: 30, completion: 10, cached: 5, errors: 2 },
    year: { requests: 4, prompt: 40, completion: 10, cached: 5, errors: 3 },
    all: { requests: 5, prompt: 50, completion: 10, cached: 5, errors: 4 },
  })!;

describe("usage overview store defaults and selection", () => {
  it("loads tray defaults before fetching and adopts them", async () => {
    const defaults = deferred<unknown>();
    const fetchSummary = vi.fn(async (source: "gateway" | "local") =>
      makeSummary(source === "local" ? 80 : 150),
    );
    const store = createUsageOverviewStore({
      loadDefaults: () => defaults.promise,
      fetchSummary,
    });
    const states: UsageOverviewState[] = [];
    store.subscribe(() => states.push(store.getState()));

    const activation = store.activate();
    expect(fetchSummary).not.toHaveBeenCalled();
    expect(store.getState()).toMatchObject({ status: "loading", summary: null });

    defaults.resolve({ source: "local", period: "month" });
    await activation;
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(fetchSummary.mock.calls[0][0]).toBe("local");
    expect(store.getState()).toMatchObject({
      source: "local",
      period: "month",
      status: "ready",
      summarySource: "local",
      error: false,
    });
    expect(store.getState().summary?.day.tokens).toBe(80);
    expect(states.length).toBeGreaterThan(1);
  });

  it("falls back to the local default selection when the bridge is unavailable", async () => {
    const fetchSummary = vi.fn(async () => makeSummary(150));
    const store = createUsageOverviewStore({
      loadDefaults: async () => {
        throw new Error("IPC unavailable");
      },
      fetchSummary,
    });
    await store.activate();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(fetchSummary.mock.calls[0][0]).toBe("gateway");
    expect(store.getState()).toMatchObject({
      source: "gateway",
      period: "day",
      status: "ready",
      summarySource: "gateway",
    });
  });

  it("switches period from the already fetched summary without writing back or refetching", async () => {
    const loadDefaults = vi.fn(async () => ({ source: "gateway", period: "day" }));
    const fetchSummary = vi.fn(async () => makeSummary(150));
    const store = createUsageOverviewStore({ loadDefaults, fetchSummary });
    await store.activate();
    const fetched = store.getState().summary;

    store.selectPeriod("week");
    expect(store.getState().period).toBe("week");
    expect(store.getState().source).toBe("gateway");
    expect(store.getState().summary).toBe(fetched);
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(loadDefaults).toHaveBeenCalledTimes(1);
  });

  it("replaces the summary when switching source instead of combining both sources", async () => {
    const gateway = deferred<TraySummary>();
    const local = deferred<TraySummary>();
    const fetchSummary = vi.fn((source: "gateway" | "local") =>
      source === "gateway" ? gateway.promise : local.promise,
    );
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary,
    });
    const activation = store.activate();
    await flush();
    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(fetchSummary.mock.calls[0][0]).toBe("gateway");
    gateway.resolve(makeSummary(150));
    await activation;
    expect(store.getState().summary?.day.tokens).toBe(150);

    store.selectSource("local");
    expect(store.getState()).toMatchObject({
      source: "local",
      status: "loading",
      summary: null,
      summarySource: null,
    });
    expect(fetchSummary).toHaveBeenCalledTimes(2);
    expect(fetchSummary.mock.calls[1][0]).toBe("local");

    local.resolve(makeSummary(80));
    await flush();
    expect(store.getState()).toMatchObject({
      source: "local",
      status: "ready",
      summarySource: "local",
    });
    expect(store.getState().summary?.day.tokens).toBe(80);
  });
});

describe("usage overview store async safety", () => {
  it("ignores a superseded response from the previous source", async () => {
    const gateway = deferred<TraySummary>();
    const local = deferred<TraySummary>();
    const fetchSummary = vi.fn((source: "gateway" | "local") =>
      source === "gateway" ? gateway.promise : local.promise,
    );
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary,
    });
    const activation = store.activate();
    await flush();
    const gatewaySignal = fetchSummary.mock.calls[0][1] as AbortSignal;

    store.selectSource("local");
    expect(gatewaySignal.aborted).toBe(true);
    local.resolve(makeSummary(80));
    await flush();
    expect(store.getState()).toMatchObject({ source: "local", status: "ready" });

    gateway.resolve(makeSummary(150));
    await activation;
    await flush();
    expect(store.getState()).toMatchObject({
      source: "local",
      status: "ready",
      summarySource: "local",
    });
    expect(store.getState().summary?.day.tokens).toBe(80);
  });

  it("restores tray defaults and refetches when the panel reopens", async () => {
    const loadDefaults = vi
      .fn()
      .mockResolvedValueOnce({ source: "gateway", period: "day" })
      .mockResolvedValueOnce({ source: "gateway", period: "week" });
    const fetchSummary = vi.fn(async (source: "gateway" | "local") =>
      makeSummary(source === "local" ? 80 : 150),
    );
    const store = createUsageOverviewStore({ loadDefaults, fetchSummary });
    await store.activate();
    store.selectSource("local");
    await flush();
    store.selectPeriod("all");
    expect(store.getState()).toMatchObject({ source: "local", period: "all" });

    await store.reopen();
    expect(loadDefaults).toHaveBeenCalledTimes(2);
    expect(fetchSummary).toHaveBeenCalledTimes(3);
    expect(fetchSummary.mock.calls[2][0]).toBe("gateway");
    expect(store.getState()).toMatchObject({
      source: "gateway",
      period: "week",
      status: "ready",
      summarySource: "gateway",
      error: false,
    });
  });

  it("surfaces fetch failures, retries, and keeps the old summary after a failed refresh", async () => {
    const fetchSummary = vi
      .fn()
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(makeSummary(150))
      .mockRejectedValueOnce(new Error("still offline"))
      .mockResolvedValueOnce(makeSummary(200));
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary,
    });
    await store.activate();
    expect(store.getState()).toMatchObject({
      status: "error",
      error: true,
      summary: null,
      summarySource: null,
    });

    await store.retry();
    expect(store.getState()).toMatchObject({ status: "ready", error: false });
    const first = store.getState().summary;

    await store.refresh();
    expect(store.getState()).toMatchObject({
      status: "ready",
      error: true,
      summarySource: "gateway",
    });
    expect(store.getState().summary).toBe(first);

    await store.refresh();
    expect(store.getState()).toMatchObject({ status: "ready", error: false });
    expect(store.getState().summary?.day.tokens).toBe(200);
  });

  it("drops visible data and in-flight answers when the session is cleared", async () => {
    const first = deferred<TraySummary>();
    const second = deferred<TraySummary>();
    const fetchSummary = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const loadDefaults = vi.fn(async () => ({ source: "gateway", period: "day" }));
    const store = createUsageOverviewStore({ loadDefaults, fetchSummary });
    const activation = store.activate();
    await flush();
    const firstSignal = fetchSummary.mock.calls[0][1] as AbortSignal;

    store.clear();
    expect(firstSignal.aborted).toBe(true);
    expect(store.getState()).toMatchObject({
      status: "loading",
      summary: null,
      summarySource: null,
      error: false,
    });
    first.resolve(makeSummary(150));
    await activation;
    await flush();
    expect(store.getState().summary).toBeNull();

    const again = store.activate();
    await flush();
    expect(loadDefaults).toHaveBeenCalledTimes(2);
    second.resolve(makeSummary(80));
    await again;
    expect(store.getState()).toMatchObject({ status: "ready", summarySource: "gateway" });
  });

  it("stops notifying and ignores late answers after dispose", async () => {
    const pending = deferred<TraySummary>();
    const store = createUsageOverviewStore({
      loadDefaults: async () => ({ source: "gateway", period: "day" }),
      fetchSummary: async () => pending.promise,
    });
    let notifications = 0;
    store.subscribe(() => {
      notifications += 1;
    });
    const activation = store.activate();
    await flush();
    const before = notifications;
    store.dispose();
    const signal = (await vi.waitFor(() => store.getState())).summary === null;
    pending.resolve(makeSummary(150));
    await activation;
    await flush();
    expect(signal).toBe(true);
    expect(notifications).toBe(before);
    expect(store.getState().summary).toBeNull();
  });
});

it("ticks the detail loaders on the overview clock only while visible and enabled", async () => {
  vi.useFakeTimers();
  const onInterval = vi.fn();
  const store = createUsageOverviewStore({
    loadDefaults: async () => ({ source: "gateway", period: "day" }),
    fetchSummary: async () => makeSummary(1),
    intervalMs: 30000,
    onInterval,
  });
  try {
    await store.activate();
    store.start();
    await vi.advanceTimersByTimeAsync(30000);
    expect(onInterval).toHaveBeenCalledTimes(1);
    store.stop();
    await vi.advanceTimersByTimeAsync(30000);
    store.setAutoRefresh(false);
    store.start();
    await vi.advanceTimersByTimeAsync(30000);
    expect(onInterval).toHaveBeenCalledTimes(1);
  } finally {
    store.dispose();
    vi.useRealTimers();
  }
});

it("does not resume loading when tray defaults arrive after collapse", async () => {
  const defaults = deferred<unknown>();
  const fetchSummary = vi.fn(async () => makeSummary(1));
  const store = createUsageOverviewStore({ loadDefaults: () => defaults.promise, fetchSummary });
  const activation = store.activate();
  store.stop();
  defaults.resolve({ source: "local", period: "day" });
  await activation;
  expect(fetchSummary).not.toHaveBeenCalled();
  store.dispose();
});
