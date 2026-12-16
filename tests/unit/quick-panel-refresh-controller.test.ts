import { describe, it, expect, vi } from "vitest";
import { createPanelCache } from "@/panel/pages/quick-panel/refresh/cache";
import {
  createRefreshController,
  type RefreshControllerState,
} from "@/panel/pages/quick-panel/refresh/refreshController";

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

interface FakeTimer {
  tick(ms: number): void;
  intervals: Array<{ fn: () => void; ms: number; cleared: boolean }>;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
}

function fakeTimer(): FakeTimer {
  const intervals: FakeTimer["intervals"] = [];
  return {
    intervals,
    tick(ms) {
      for (const interval of intervals) {
        if (!interval.cleared && interval.ms <= ms) interval.fn();
      }
    },
    setInterval(fn, ms) {
      const entry = { fn, ms, cleared: false };
      intervals.push(entry);
      return entry;
    },
    clearInterval(handle) {
      const entry = handle as { cleared: boolean } | null;
      if (entry) entry.cleared = true;
    },
  };
}

function makeController(overrides: {
  fetchData?: (filters: Record<string, string>, signal?: AbortSignal) => Promise<number>;
  identity?: string;
  timer?: FakeTimer;
} = {}) {
  const timer = overrides.timer ?? fakeTimer();
  const fetchData = vi.fn(
    overrides.fetchData ?? (async () => 100),
  );
  const cache = createPanelCache<number>();
  let clock = 1000;
  const controller = createRefreshController<number>({
    scope: "overview",
    cache,
    identity: overrides.identity ?? "user:1",
    fetchData,
    now: () => clock,
    timer,
  });
  const states: RefreshControllerState<number>[] = [];
  controller.subscribe(() => states.push(controller.getState()));
  return {
    controller,
    cache,
    fetchData,
    timer,
    states,
    advance: (ms: number) => {
      clock += ms;
    },
    clockNow: () => clock,
  };
}

describe("refresh controller cache-first loading", () => {
  it("shows the cached value for the same identity and filters before refetching", async () => {
    const pending = deferred<number>();
    const { controller, cache, fetchData } = makeController({ fetchData: () => pending.promise });
    cache.write(
      { scope: "overview", identity: "user:1", filters: { source: "gateway" } },
      42,
      900,
    );

    controller.setFilters({ source: "gateway" });
    expect(controller.getState()).toMatchObject({
      data: 42,
      updatedAt: 900,
      status: "refreshing",
    });
    expect(fetchData).toHaveBeenCalledTimes(1);
    pending.resolve(43);
    await flush();
    expect(controller.getState()).toMatchObject({ data: 43, status: "ready", error: false });
  });

  it("never shows a cached value of another identity", async () => {
    const pending = deferred<number>();
    const { controller, cache } = makeController({ fetchData: () => pending.promise });
    cache.write(
      { scope: "overview", identity: "user:2", filters: { source: "gateway" } },
      42,
      900,
    );
    controller.setFilters({ source: "gateway" });
    expect(controller.getState()).toMatchObject({ data: null, status: "loading" });
  });

  it("never shows a cached value of another filter combination", async () => {
    const pending = deferred<number>();
    const { controller, cache } = makeController({ fetchData: () => pending.promise });
    cache.write(
      { scope: "overview", identity: "user:1", filters: { source: "local" } },
      42,
      900,
    );
    controller.setFilters({ source: "gateway" });
    expect(controller.getState()).toMatchObject({ data: null, status: "loading" });
  });
});

describe("refresh controller request coalescing", () => {
  it("merges concurrent refreshes into a single request", async () => {
    const pending = deferred<number>();
    const { controller, fetchData } = makeController({ fetchData: () => pending.promise });
    controller.setFilters({ source: "gateway" });
    const first = controller.refresh();
    const second = controller.refresh();
    expect(fetchData).toHaveBeenCalledTimes(1);
    pending.resolve(7);
    await Promise.all([first, second]);
    expect(controller.getState().data).toBe(7);
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  it("does not refetch when the same filters are selected again", async () => {
    const { controller, fetchData } = makeController();
    controller.setFilters({ source: "gateway" });
    await flush();
    expect(fetchData).toHaveBeenCalledTimes(1);
    controller.setFilters({ source: "gateway" });
    await flush();
    expect(fetchData).toHaveBeenCalledTimes(1);
  });
});

describe("refresh controller stale response protection", () => {
  it("drops an older response that resolves after a newer filter took over", async () => {
    const gateway = deferred<number>();
    const local = deferred<number>();
    const { controller, fetchData } = makeController({
      fetchData: (filters) => (filters.source === "gateway" ? gateway.promise : local.promise),
    });

    controller.setFilters({ source: "gateway" });
    await flush();
    const gatewaySignal = fetchData.mock.calls[0][1] as AbortSignal;
    controller.setFilters({ source: "local" });
    expect(gatewaySignal.aborted).toBe(true);

    local.resolve(20);
    await flush();
    expect(controller.getState()).toMatchObject({ data: 20, status: "ready" });

    gateway.resolve(10);
    await flush();
    expect(controller.getState()).toMatchObject({ data: 20, filters: { source: "local" } });
  });
});

describe("refresh controller failure handling", () => {
  it("keeps the previous value and its timestamp when a refresh fails", async () => {
    let attempt = 0;
    const { controller, advance } = makeController({
      fetchData: async () => {
        attempt += 1;
        if (attempt === 1) return 100;
        throw new Error("offline");
      },
    });
    controller.setFilters({ source: "gateway" });
    await flush();
    const updatedAt = controller.getState().updatedAt;
    expect(controller.getState()).toMatchObject({ data: 100, status: "ready", error: false });

    advance(5000);
    await controller.refresh();
    expect(controller.getState()).toMatchObject({
      data: 100,
      updatedAt,
      status: "ready",
      error: true,
    });
  });

  it("reports a failed first load as an error without inventing data", async () => {
    const { controller } = makeController({
      fetchData: async () => {
        throw new Error("offline");
      },
    });
    controller.setFilters({ source: "gateway" });
    await flush();
    expect(controller.getState()).toMatchObject({
      data: null,
      updatedAt: null,
      status: "error",
      error: true,
    });
  });

  it("recovers on the next successful refresh and clears the failure flag", async () => {
    let attempt = 0;
    const { controller, advance } = makeController({
      fetchData: async () => {
        attempt += 1;
        if (attempt === 1) throw new Error("offline");
        return 55;
      },
    });
    controller.setFilters({ source: "gateway" });
    await flush();
    expect(controller.getState().error).toBe(true);

    advance(30000);
    await controller.refresh();
    expect(controller.getState()).toMatchObject({
      data: 55,
      status: "ready",
      error: false,
      updatedAt: 31000,
    });
  });
});

describe("refresh controller session lock", () => {
  it("drops visible data and cached values as soon as the session locks", async () => {
    const { controller, cache, advance } = makeController();
    controller.setFilters({ source: "gateway" });
    await flush();
    expect(cache.size()).toBe(1);

    advance(1000);
    controller.lock();
    expect(controller.getState()).toMatchObject({
      data: null,
      updatedAt: null,
      status: "locked",
      error: false,
    });
    expect(cache.size()).toBe(0);
    expect(controller.getState().identity).toBe("locked");
  });

  it("drops data when the account identity changes", async () => {
    const { controller } = makeController();
    controller.setFilters({ source: "gateway" });
    await flush();
    expect(controller.getState().data).toBe(100);

    controller.setIdentity("user:2");
    expect(controller.getState()).toMatchObject({ data: null, updatedAt: null });
  });

  it("refuses to fetch while locked", async () => {
    const { controller, fetchData } = makeController();
    controller.lock();
    await controller.refresh();
    expect(fetchData).not.toHaveBeenCalled();
  });
});

describe("refresh controller visibility lifecycle", () => {
  it("stops polling once hidden and does not keep a timer around", async () => {
    const { controller, fetchData, timer } = makeController();
    controller.start();
    await flush();
    expect(fetchData).toHaveBeenCalledTimes(1);

    timer.tick(30000);
    await flush();
    expect(fetchData).toHaveBeenCalledTimes(2);

    controller.stop();
    timer.tick(30000);
    await flush();
    expect(fetchData).toHaveBeenCalledTimes(2);
    expect(timer.intervals.every((interval) => interval.cleared)).toBe(true);
  });

  it("does not duplicate the initial request when shown twice", async () => {
    const { controller, fetchData } = makeController();
    controller.start();
    controller.start();
    await flush();
    expect(fetchData).toHaveBeenCalledTimes(1);
    expect(controller.getState().data).toBe(100);
  });

  it("honors a disabled auto refresh by never scheduling a timer", async () => {
    const { controller, fetchData, timer } = makeController();
    controller.setIntervalMs(null);
    controller.start();
    await flush();
    expect(fetchData).toHaveBeenCalledTimes(1);
    timer.tick(60000);
    await flush();
    expect(fetchData).toHaveBeenCalledTimes(1);
  });

  it("re-reads the cache on every reopen so the last successful value shows first", async () => {
    const { controller, cache } = makeController();
    controller.setFilters({ source: "gateway" });
    await flush();
    controller.stop();

    cache.write(
      { scope: "overview", identity: "user:1", filters: { source: "gateway" } },
      777,
      5000,
    );
    controller.start();
    expect(controller.getState()).toMatchObject({ data: 777, updatedAt: 5000 });
    await flush();
  });
});
