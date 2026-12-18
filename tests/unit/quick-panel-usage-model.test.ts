// Quick panel usage page model: metric/dimension availability, selection
// fallback, ranking sort and preference persistence. Pure functions only so the
// chart and ranking stay testable without a DOM.
import { describe, it, expect } from "vitest";
import {
  USAGE_DIMENSIONS,
  USAGE_METRICS,
  parseUsageSnapshot,
  resolveUsageSelection,
  usageDimensionsFor,
  usageMetricsFor,
} from "@/panel/pages/quick-panel/usage/usageModel";
import {
  rankingShare,
  sortRankingRows,
} from "@/panel/pages/quick-panel/usage/usageRanking";
import { buildTrendBars, currentBucketKey, formatBucketLabel } from "@/panel/pages/quick-panel/usage/usageTrend";
import {
  DEFAULT_USAGE_PREFERENCES,
  USAGE_PREFERENCES_STORAGE_KEY,
  readUsagePreferences,
  writeUsagePreferences,
  type UsageStorage,
} from "@/panel/pages/quick-panel/usage/usagePreferences";
import { parseUsageSnapshot as parseSharedSnapshot } from "@/shared/quickPanel/usage";

function memoryStorage(initial: Record<string, string> = {}): UsageStorage & { readonly data: Record<string, string> } {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key) => (key in data ? data[key] : null),
    setItem: (key, value) => {
      data[key] = value;
    },
  };
}

function row(key: string, tokens: number, requests: number, cost: number | null = null) {
  return {
    key,
    label: key,
    tokens,
    requests,
    cost: cost == null ? null : { amount: cost, currency: "USD" as const },
  };
}

const snapshot = {
  source: "gateway",
  period: "day",
  currency: "USD",
  bucketKind: "hour",
  totals: {
    tokens: 300,
    input: 200,
    output: 100,
    cached: 40,
    requests: 3,
    cost: { amount: 1.5, currency: "USD" },
  },
  buckets: [
    { key: "2026-12-17 08:00", tokens: 100, input: 60, output: 40, cached: 10, requests: 1, cost: { amount: 0.5, currency: "USD" } },
    { key: "2026-12-17 09:00", tokens: 200, input: 140, output: 60, cached: 30, requests: 2, cost: null },
  ],
  rankings: {
    model: [row("gpt-5", 200, 2, 1), row("claude", 100, 1, 0.5)],
    provider: [row("openai", 200, 2, 1), row("anthropic", 100, 1, 0.5)],
  },
  dimensions: ["model", "provider"] as const,
};

describe("usage page metric and dimension availability", () => {
  it("offers tokens, reference cost and request/record metrics for both sources", () => {
    expect(USAGE_METRICS).toEqual(["tokens", "cost", "requests"]);
    expect(usageMetricsFor("gateway")).toEqual(["tokens", "cost", "requests"]);
    expect(usageMetricsFor("local")).toEqual(["tokens", "cost", "requests"]);
  });

  it("offers model and provider for the gateway and model plus tool for local sessions", () => {
    expect(USAGE_DIMENSIONS).toEqual(["model", "provider", "tool"]);
    expect(usageDimensionsFor("gateway")).toEqual(["model", "provider"]);
    expect(usageDimensionsFor("local")).toEqual(["model", "tool"]);
  });

  it("falls back to model when the remembered dimension is unavailable for the source", () => {
    expect(resolveUsageSelection("gateway", { metric: "cost", dimension: "provider" })).toEqual({
      metric: "cost",
      dimension: "provider",
    });
    expect(resolveUsageSelection("local", { metric: "cost", dimension: "provider" })).toEqual({
      metric: "cost",
      dimension: "model",
    });
    expect(resolveUsageSelection("local", { metric: "requests", dimension: "tool" })).toEqual({
      metric: "requests",
      dimension: "tool",
    });
  });

  it("falls back to tokens for an unknown metric", () => {
    expect(resolveUsageSelection("gateway", { metric: "latency", dimension: "tool" })).toEqual({
      metric: "tokens",
      dimension: "model",
    });
  });
});

describe("usage ranking order and shares", () => {
  const rows = [
    row("small", 10, 1, 4),
    row("big", 100, 3, null),
    row("medium", 50, 2, 1),
  ];

  it("sorts by tokens and requests while keeping unknown costs last", () => {
    expect(sortRankingRows(rows, "tokens").map((r) => r.key)).toEqual(["big", "medium", "small"]);
    expect(sortRankingRows(rows, "requests").map((r) => r.key)).toEqual(["big", "medium", "small"]);
    expect(sortRankingRows(rows, "cost").map((r) => r.key)).toEqual(["small", "medium", "big"]);
  });

  it("breaks ties by key so the order stays stable", () => {
    const tied = [row("b", 5, 1, null), row("a", 5, 1, null)];
    expect(sortRankingRows(tied, "tokens").map((r) => r.key)).toEqual(["a", "b"]);
  });

  it("computes shares against known values and never counts an unknown cost as zero", () => {
    expect(rankingShare(rows, "tokens").map((share) => Math.round(share * 100))).toEqual([6, 63, 31]);
    // Known reference costs only: 4 + 1 = 5, the unknown row has no share.
    expect(rankingShare(rows, "cost")).toEqual([0.8, null, 0.2]);
    expect(rankingShare([], "tokens")).toEqual([]);
    expect(rankingShare([row("only", 0, 0, null)], "tokens")).toEqual([null]);
  });
});

describe("usage trend bars and bucket labels", () => {
  it("labels hour buckets by local clock and day buckets by month and day", () => {
    expect(formatBucketLabel("2026-12-17 08:00")).toBe("08:00");
    expect(formatBucketLabel("2026-12-17")).toBe("12-17");
  });

  it("resolves the current bucket key in local time for hour and day grids", () => {
    const morning = new Date(2026, 11, 17, 9, 30).getTime();
    expect(currentBucketKey("hour", morning)).toBe("2026-12-17 09:00");
    expect(currentBucketKey("day", morning)).toBe("2026-12-17");

    const padded = new Date(2026, 0, 5, 3, 7).getTime();
    expect(currentBucketKey("hour", padded)).toBe("2026-01-05 03:00");
    expect(currentBucketKey("day", padded)).toBe("2026-01-05");
  });

  it("builds bars for the selected metric and scales them to the largest known value", () => {
    const bars = buildTrendBars(snapshot.buckets, "tokens");
    expect(bars.map((bar) => bar.label)).toEqual(["08:00", "09:00"]);
    expect(bars.map((bar) => bar.value)).toEqual([100, 200]);
    expect(bars.map((bar) => bar.ratio)).toEqual([0.5, 1]);

    const costBars = buildTrendBars(snapshot.buckets, "cost");
    expect(costBars[0].value).toBe(0.5);
    // A bucket without a known price keeps an unknown bar instead of a zero bar.
    expect(costBars[1].value).toBeNull();
    expect(costBars[1].ratio).toBe(0);
  });

  it("returns zero ratios for an all-zero series", () => {
    const bars = buildTrendBars(
      [
        { key: "2026-12-17 00:00", tokens: 0, input: 0, output: 0, cached: 0, requests: 0, cost: null },
      ],
      "requests",
    );
    expect(bars).toHaveLength(1);
    expect(bars[0].ratio).toBe(0);
  });
});

describe("usage preference persistence", () => {
  it("defaults to tokens and model", () => {
    expect(DEFAULT_USAGE_PREFERENCES).toEqual({ metric: "tokens", dimension: "model" });
    expect(readUsagePreferences(memoryStorage())).toEqual(DEFAULT_USAGE_PREFERENCES);
  });

  it("round-trips a valid selection and ignores malformed payloads", () => {
    const storage = memoryStorage();
    writeUsagePreferences(storage, { metric: "cost", dimension: "provider" });
    expect(readUsagePreferences(storage)).toEqual({ metric: "cost", dimension: "provider" });
    expect(Object.values(storage.data)[0]).toContain("cost");

    expect(readUsagePreferences(memoryStorage({ [USAGE_PREFERENCES_STORAGE_KEY]: "not json" }))).toEqual(DEFAULT_USAGE_PREFERENCES);
    expect(readUsagePreferences(memoryStorage({ [USAGE_PREFERENCES_STORAGE_KEY]: JSON.stringify({ metric: "latency" }) }))).toEqual(
      DEFAULT_USAGE_PREFERENCES,
    );
    expect(
      readUsagePreferences(memoryStorage({ [USAGE_PREFERENCES_STORAGE_KEY]: JSON.stringify({ metric: "cost", dimension: "session" }) })),
    ).toEqual({ metric: "cost", dimension: "model" });
  });

  it("stays usable when storage throws", () => {
    const throwing: UsageStorage = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readUsagePreferences(throwing)).toEqual(DEFAULT_USAGE_PREFERENCES);
    expect(() => writeUsagePreferences(throwing, { metric: "requests", dimension: "tool" })).not.toThrow();
  });
});

describe("usage snapshot parsing", () => {
  it("parses a well-formed snapshot and rejects unrelated payloads", () => {
    const parsed = parseUsageSnapshot(snapshot);
    expect(parsed).not.toBeNull();
    expect(parsed!.buckets).toHaveLength(2);
    expect(parsed!.rankings.model[0]).toMatchObject({ key: "gpt-5", tokens: 200 });
    expect(parsed!.dimensions).toEqual(["model", "provider"]);

    expect(parseUsageSnapshot(null)).toBeNull();
    expect(parseUsageSnapshot({})).toBeNull();
    expect(parseUsageSnapshot({ source: "both", period: "day" })).toBeNull();
  });

  it("keeps the shared parser and the page parser in agreement", () => {
    expect(parseSharedSnapshot(snapshot)?.totals.tokens).toBe(300);
    expect(parseUsageSnapshot(snapshot)?.totals.tokens).toBe(300);
    expect(parseSharedSnapshot({ source: "gateway" })).toBeNull();
  });

  it("normalizes missing numeric fields to zero instead of NaN", () => {
    const parsed = parseUsageSnapshot({
      source: "local",
      period: "week",
      currency: "CNY",
      bucketKind: "day",
      totals: {},
      buckets: [{ key: "2026-12-15" }, { key: "2026-12-16", tokens: 5 }],
      rankings: { model: [{ key: "gpt-5" }] },
      dimensions: ["model", "tool"],
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.totals).toMatchObject({ tokens: 0, input: 0, output: 0, cached: 0, requests: 0, cost: null });
    expect(parsed!.buckets[0]).toMatchObject({ key: "2026-12-15", tokens: 0, cost: null });
    expect(parsed!.rankings.model[0]).toMatchObject({ key: "gpt-5", tokens: 0, cost: null });
    expect(parsed!.rankings.provider).toEqual([]);
    expect(parsed!.rankings.tool).toEqual([]);
  });
});
