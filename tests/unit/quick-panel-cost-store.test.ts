import { describe, expect, it, vi } from "vitest";
import {
  createUsageCostStore,
  type UsageCostState,
} from "@/panel/pages/quick-panel/cost/costStore";
import type { UsageCostSummary } from "@/shared/utils/usageMoney";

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

function summary(requests: number, currency: "USD" | "CNY" = "USD"): UsageCostSummary {
  return {
    currency,
    total: {
      requests,
      reference: [{ amount: requests, currency }],
      channel: [{ amount: requests / 2, currency }],
      legacy: [],
      savings: { amount: requests / 2, currency },
      discount: 0.5,
      comparableRequests: requests,
      legacyRequests: 0,
    },
    byModel: [],
    byProvider: [],
    buckets: [],
  };
}

describe("quick panel cost store", () => {
  it("loads the cost summary for exactly the selected source and period", async () => {
    const fetchSummary = vi.fn(async () => summary(2));
    const store = createUsageCostStore({ fetchSummary });

    await store.load("gateway", "day");

    expect(fetchSummary).toHaveBeenCalledTimes(1);
    expect(fetchSummary.mock.calls[0].slice(0, 2)).toEqual(["gateway", "day"]);
    expect(store.getState()).toMatchObject({ status: "ready", source: "gateway", period: "day" });
    expect(store.getState().summary?.total.requests).toBe(2);
  });

  it("refetches when the period changes and never shows the previous period data", async () => {
    const pending: Array<ReturnType<typeof deferred<UsageCostSummary>>> = [];
    const fetchSummary = vi.fn(() => {
      const next = deferred<UsageCostSummary>();
      pending.push(next);
      return next.promise;
    });
    const store = createUsageCostStore({ fetchSummary });

    const first = store.load("gateway", "day");
    pending[0].resolve(summary(2));
    await first;
    expect(store.getState().summary?.total.requests).toBe(2);

    const second = store.load("gateway", "week");
    expect(store.getState()).toMatchObject({ status: "loading", period: "week", summary: null });
    pending[1].resolve(summary(7));
    await second;

    expect(fetchSummary).toHaveBeenCalledTimes(2);
    expect(store.getState().summary?.total.requests).toBe(7);
  });

  it("drops a response that belongs to a superseded selection", async () => {
    const pending: Array<ReturnType<typeof deferred<UsageCostSummary>>> = [];
    const fetchSummary = vi.fn(() => {
      const next = deferred<UsageCostSummary>();
      pending.push(next);
      return next.promise;
    });
    const store = createUsageCostStore({ fetchSummary });

    const stale = store.load("gateway", "day");
    const current = store.load("local", "month");
    pending[1].resolve(summary(9, "CNY"));
    await current;
    pending[0].resolve(summary(1));
    await stale;
    await flush();

    expect(store.getState()).toMatchObject({ source: "local", period: "month", status: "ready" });
    expect(store.getState().summary?.total.requests).toBe(9);
    expect(store.getState().summary?.currency).toBe("CNY");
  });

  it("keeps the last summary visible when a refresh fails", async () => {
    const fetchSummary = vi.fn<() => Promise<UsageCostSummary>>()
      .mockResolvedValueOnce(summary(3))
      .mockRejectedValueOnce(new Error("offline"));
    const store = createUsageCostStore({ fetchSummary });

    await store.load("gateway", "day");
    await store.load("gateway", "day");

    expect(store.getState()).toMatchObject({ status: "ready", error: true });
    expect(store.getState().summary?.total.requests).toBe(3);
  });

  it("reports an error without a summary when the first load fails", async () => {
    const fetchSummary = vi.fn(async () => {
      throw new Error("offline");
    });
    const store = createUsageCostStore({ fetchSummary });

    await store.load("gateway", "day");

    expect(store.getState()).toMatchObject({ status: "error", summary: null, error: true });
  });

  it("clears the visible cost data when the session locks", async () => {
    const store = createUsageCostStore({ fetchSummary: async () => summary(4) });
    await store.load("gateway", "day");
    expect(store.getState().summary).not.toBeNull();

    store.clear();

    expect(store.getState()).toMatchObject({ status: "loading", summary: null });
  });

  it("notifies subscribers on every state transition", async () => {
    const store = createUsageCostStore({ fetchSummary: async () => summary(1) });
    const states: UsageCostState[] = [];
    store.subscribe(() => states.push(store.getState()));

    await store.load("gateway", "day");

    expect(states.map((state) => state.status)).toEqual(["loading", "ready"]);
  });
});

it("coalesces concurrent refreshes and retains the previous success time on failure", async () => {
  const pending = deferred<UsageCostSummary>();
  const fetchSummary = vi.fn().mockResolvedValueOnce(summary(2)).mockReturnValue(pending.promise);
  const store = createUsageCostStore({ fetchSummary });
  await store.load("gateway", "week");
  const first = store.getState().updatedAt;
  expect(first).toBeTypeOf("number");
  const refresh = store.load("gateway", "week");
  void store.load("gateway", "week");
  expect(fetchSummary).toHaveBeenCalledTimes(2);
  pending.reject(new Error("offline"));
  await refresh;
  expect(store.getState()).toMatchObject({ updatedAt: first, error: true, summary: summary(2) });
  await store.load("local", "day");
  expect(store.getState().updatedAt).toBeNull();
});
