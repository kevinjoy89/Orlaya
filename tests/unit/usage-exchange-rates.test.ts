import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { cache } = vi.hoisted(() => ({ cache: new Map<string, number>() }));

vi.mock("../../src/lib/db/helpers/kvStore.js", () => ({
  makeKv: () => ({
    getAll: async () => Object.fromEntries(cache),
    setMany: async (entries: Record<string, number>) => {
      for (const [key, value] of Object.entries(entries)) cache.set(key, value);
    },
  }),
}));

function observations(date: string, usdPerEuro: number, cnyPerEuro: number) {
  return [
    { date, base: "EUR", quote: "USD", rate: usdPerEuro },
    { date, base: "EUR", quote: "CNY", rate: cnyPerEuro },
  ];
}

describe("usage exchange rates", () => {
  const fetchRates = vi.fn<typeof fetch>();

  beforeEach(() => {
    vi.resetModules();
    cache.clear();
    fetchRates.mockReset();
    vi.stubGlobal("fetch", fetchRates);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-18T09:00:00Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("batches historical dates and uses only a same-day or recent earlier publication", async () => {
    fetchRates.mockResolvedValue(Response.json([
      ...observations("2026-02-13", 1.25, 9),
      ...observations("2026-02-25", 1, 7),
      ...observations("2026-02-27", 2, 12),
      ...observations("2026-03-01", 2, 0),
      ...observations("2026-03-06", 1, 8),
    ]));
    const { getUsageExchangeRates } = await import("../../src/lib/db/repos/usageExchangeRates");
    const rates = await getUsageExchangeRates([
      "2026-02-14", "2026-02-20", "2026-02-21", "2026-02-27", "2026-03-01", "2026-02-30",
    ]);
    expect([...rates]).toEqual([
      ["2026-02-14", { date: "2026-02-13", cnyPerUsd: 7.2 }],
      ["2026-02-20", { date: "2026-02-13", cnyPerUsd: 7.2 }],
      ["2026-02-27", { date: "2026-02-27", cnyPerUsd: 6 }],
      ["2026-03-01", { date: "2026-02-27", cnyPerUsd: 6 }],
    ]);
    expect(fetchRates).toHaveBeenCalledTimes(1);
    const [url, options] = fetchRates.mock.calls[0];
    expect(String(url)).toBe(
      "https://api.frankfurter.dev/v2/providers/ecb/rates?base=EUR&quotes=USD%2CCNY&from=2026-02-07&to=2026-03-01",
    );
    expect(options).toEqual({ redirect: "error", signal: expect.any(AbortSignal) });

    vi.resetModules();
    const reloaded = await import("../../src/lib/db/repos/usageExchangeRates");
    expect(await reloaded.getUsageExchangeRates(["2026-02-14", "2026-02-27"])).toEqual(
      new Map([["2026-02-14", rates.get("2026-02-14")], ["2026-02-27", rates.get("2026-02-27")]]),
    );
    expect(fetchRates).toHaveBeenCalledTimes(1);
  });

  it("refreshes a provisional rate once the current day's publication is available", async () => {
    fetchRates
      .mockResolvedValueOnce(Response.json(observations("2026-03-17", 1, 7)))
      .mockResolvedValueOnce(Response.json(observations("2026-03-18", 1, 8)));
    const { getUsageExchangeRates } = await import("../../src/lib/db/repos/usageExchangeRates");

    expect((await getUsageExchangeRates(["2026-03-18"])).get("2026-03-18")).toEqual({
      date: "2026-03-17", cnyPerUsd: 7,
    });
    await getUsageExchangeRates(["2026-03-18"]);
    expect(fetchRates).toHaveBeenCalledTimes(1);
    vi.setSystemTime(new Date("2026-03-18T16:00:00Z"));
    expect((await getUsageExchangeRates(["2026-03-18"])).get("2026-03-18")).toEqual({
      date: "2026-03-18", cnyPerUsd: 8,
    });
    expect(fetchRates).toHaveBeenCalledTimes(2);
  });

  it("coalesces concurrent lookups and keeps cached rates when the provider fails", async () => {
    fetchRates
      .mockResolvedValueOnce(Response.json(observations("2026-03-10", 1, 7)))
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce(Response.json(observations("2026-03-11", 1, 8)));
    const { getUsageExchangeRates } = await import("../../src/lib/db/repos/usageExchangeRates");
    const results = await Promise.all([
      getUsageExchangeRates(["2026-03-10"]),
      getUsageExchangeRates(["2026-03-10"]),
    ]);
    expect(results[1]).toEqual(results[0]);
    expect(fetchRates).toHaveBeenCalledTimes(1);

    const dates = ["2026-03-10", "2026-03-11", "2026-03-18"];
    const offline = await getUsageExchangeRates(dates);
    expect([...offline]).toEqual([
      ["2026-03-10", { date: "2026-03-10", cnyPerUsd: 7 }],
      ["2026-03-11", { date: "2026-03-10", cnyPerUsd: 7 }],
    ]);
    expect(await getUsageExchangeRates(dates)).toEqual(offline);
    expect(fetchRates).toHaveBeenCalledTimes(2);

    vi.setSystemTime(new Date("2026-03-18T09:01:01Z"));
    expect((await getUsageExchangeRates(dates)).get("2026-03-11")).toEqual({
      date: "2026-03-11", cnyPerUsd: 8,
    });
    expect(fetchRates).toHaveBeenCalledTimes(3);
  });
});
