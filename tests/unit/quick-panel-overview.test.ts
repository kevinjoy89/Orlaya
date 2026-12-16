import { describe, it, expect, vi } from "vitest";
import {
  DEFAULT_TRAY_SELECTION,
  OVERVIEW_PERIODS,
  OVERVIEW_SOURCES,
  computeOverviewMetrics,
  fetchTraySummary,
  formatCacheHitRate,
  normalizeTrayDefaults,
  parseTraySummary,
  summaryEndpoint,
  type TraySummary,
} from "@/panel/pages/quick-panel/overview";

const bucket = (overrides: Record<string, unknown> = {}) => ({
  tokens: 150,
  requests: 2,
  prompt: 100,
  completion: 50,
  cached: 20,
  errors: 0,
  ...overrides,
});

const summary = (overrides: Record<string, unknown> = {}): TraySummary =>
  parseTraySummary({
    day: bucket(),
    week: bucket({ requests: 5, prompt: 200, completion: 100, cached: 100, errors: 3 }),
    month: bucket({ requests: 9 }),
    year: bucket({ requests: 12 }),
    all: bucket({ requests: 20 }),
    ...overrides,
  })!;

describe("overview data source and period model", () => {
  it("offers exactly the two mutually exclusive sources and five periods", () => {
    expect(OVERVIEW_SOURCES).toEqual(["gateway", "local"]);
    expect(OVERVIEW_PERIODS).toEqual(["day", "week", "month", "year", "all"]);
    expect(DEFAULT_TRAY_SELECTION).toEqual({ source: "gateway", period: "day" });
  });

  it("maps each source to its own tray-summary endpoint", () => {
    expect(summaryEndpoint("gateway")).toBe("/api/usage/tray-summary");
    expect(summaryEndpoint("local")).toBe("/api/agent-usage/tray-summary");
  });

  it("normalizes tray defaults and falls back per field", () => {
    expect(normalizeTrayDefaults({ source: "local", period: "month" })).toEqual({
      source: "local",
      period: "month",
    });
    expect(normalizeTrayDefaults({ source: "gateway", period: "all" })).toEqual({
      source: "gateway",
      period: "all",
    });
    expect(normalizeTrayDefaults({ source: "local", period: "nope" })).toEqual({
      source: "local",
      period: "day",
    });
    expect(normalizeTrayDefaults({ source: "remote", period: "year" })).toEqual({
      source: "gateway",
      period: "year",
    });
    for (const raw of [null, undefined, "local", 42, {}, { source: "LOCAL", period: "DAY" }]) {
      expect(normalizeTrayDefaults(raw)).toEqual(DEFAULT_TRAY_SELECTION);
    }
  });
});

describe("parsing tray summaries", () => {
  it("parses all five buckets and keeps tokens equal to prompt + completion", () => {
    const parsed = parseTraySummary({
      day: { tokens: 999, requests: 2, prompt: 100, completion: 50, cached: 20, errors: 0 },
      week: { requests: 5, prompt: 200, completion: 100, cached: 100, errors: 3 },
      month: { requests: 9, prompt: 0, completion: 0, cached: 0 },
      year: { requests: 12 },
      all: { requests: 20, errors: 1 },
      extra: { ignored: true },
    });
    expect(parsed).not.toBeNull();
    expect(parsed!.day).toEqual({
      tokens: 150,
      requests: 2,
      prompt: 100,
      completion: 50,
      cached: 20,
      errors: 0,
    });
    expect(parsed!.week.tokens).toBe(300);
    expect(parsed!.week.errors).toBe(3);
    expect(parsed!.month).toEqual({
      tokens: 0,
      requests: 9,
      prompt: 0,
      completion: 0,
      cached: 0,
      errors: null,
    });
    expect(parsed!.year.tokens).toBe(0);
    expect(parsed!.all.errors).toBe(1);
  });

  it("treats missing or invalid metric values as zero without fabricating failure data", () => {
    const parsed = parseTraySummary({
      day: { requests: 1, prompt: "100", completion: -4, cached: Number.NaN, errors: "2" },
    })!;
    expect(parsed.day).toEqual({
      tokens: 0,
      requests: 1,
      prompt: 0,
      completion: 0,
      cached: 0,
      errors: null,
    });
    // Periods absent from the payload degrade to empty buckets, not errors
    expect(parsed.all).toEqual({
      tokens: 0,
      requests: 0,
      prompt: 0,
      completion: 0,
      cached: 0,
      errors: null,
    });
  });

  it("rejects payloads that are not a tray summary", () => {
    for (const raw of [null, undefined, "text", 42, [], {}, { nope: {} }]) {
      expect(parseTraySummary(raw), JSON.stringify(raw)).toBeNull();
    }
  });
});

describe("overview metrics", () => {
  it("derives the headline metrics for the selected gateway bucket", () => {
    const metrics = computeOverviewMetrics(summary(), "gateway", "week");
    expect(metrics).toEqual({
      tokens: 300,
      input: 200,
      output: 100,
      cached: 100,
      requests: 5,
      errors: 3,
      cacheHitRate: 50,
      hasData: true,
      zeroFailures: false,
    });
  });

  it("weakens zero failures and still marks a zero-token failure period as data", () => {
    const zero = computeOverviewMetrics(summary(), "gateway", "day");
    expect(zero.errors).toBe(0);
    expect(zero.zeroFailures).toBe(true);
    expect(zero.cacheHitRate).toBe(20);
    expect(zero.hasData).toBe(true);

    const failedOnly = computeOverviewMetrics(
      parseTraySummary({ day: { requests: 0, prompt: 0, completion: 0, cached: 0, errors: 2 } })!,
      "gateway",
      "day",
    );
    expect(failedOnly.tokens).toBe(0);
    expect(failedOnly.errors).toBe(2);
    expect(failedOnly.zeroFailures).toBe(false);
    expect(failedOnly.hasData).toBe(true);
  });

  it("never reports failures for local sessions and treats missing metrics as unknown", () => {
    const local = computeOverviewMetrics(
      summary({ day: bucket({ requests: 7, prompt: 130, completion: 50, cached: 20, errors: 9 }) }),
      "local",
      "day",
    );
    expect(local.errors).toBeNull();
    expect(local.zeroFailures).toBe(false);
    expect(local.requests).toBe(7);
    expect(local.tokens).toBe(180);
    expect(local.cacheHitRate).toBeCloseTo((20 / 130) * 100);

    const empty = computeOverviewMetrics(
      parseTraySummary({ day: { requests: 0, prompt: 0, completion: 0, cached: 0 } })!,
      "gateway",
      "day",
    );
    expect(empty).toEqual({
      tokens: 0,
      input: 0,
      output: 0,
      cached: 0,
      requests: 0,
      errors: null,
      cacheHitRate: null,
      hasData: false,
      zeroFailures: false,
    });
    expect(computeOverviewMetrics(null, "gateway", "day").hasData).toBe(false);
    expect(computeOverviewMetrics(null, "local", "all").cacheHitRate).toBeNull();
  });

  it("formats cache hit rates with one decimal and a dash when unavailable", () => {
    expect(formatCacheHitRate(97.44)).toBe("97.4%");
    expect(formatCacheHitRate(86.2)).toBe("86.2%");
    expect(formatCacheHitRate(0)).toBe("0.0%");
    expect(formatCacheHitRate(null)).toBe("—");
  });
});

describe("fetching one tray summary", () => {
  it("requests only the endpoint of the selected source", async () => {
    const body = {
      day: bucket(),
      week: bucket(),
      month: bucket(),
      year: bucket(),
      all: bucket(),
    };
    const fetchImpl = vi.fn(async () => ({ ok: true, json: async () => body }));
    const signal = new AbortController().signal;

    const gateway = await fetchTraySummary("gateway", fetchImpl as any, signal);
    expect(gateway.day.tokens).toBe(150);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe("/api/usage/tray-summary");
    expect(fetchImpl.mock.calls[0][1]).toMatchObject({
      cache: "no-store",
      credentials: "same-origin",
      headers: { accept: "application/json" },
      signal,
    });

    fetchImpl.mockClear();
    await fetchTraySummary("local", fetchImpl as any);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(fetchImpl.mock.calls[0][0]).toBe("/api/agent-usage/tray-summary");
  });

  it("rejects failed responses and malformed payloads instead of reporting empty data", async () => {
    const notOk = vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }));
    await expect(fetchTraySummary("gateway", notOk as any)).rejects.toThrow(/503/);

    const brokenJson = vi.fn(async () => ({
      ok: true,
      json: async () => {
        throw new SyntaxError("bad json");
      },
    }));
    await expect(fetchTraySummary("local", brokenJson as any)).rejects.toThrow();

    const malformed = vi.fn(async () => ({ ok: true, json: async () => ({ nope: true }) }));
    await expect(fetchTraySummary("gateway", malformed as any)).rejects.toThrow();
  });
});
