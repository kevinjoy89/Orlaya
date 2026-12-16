import { describe, expect, it } from "vitest";
import {
  buildQuickPanelCostMetrics,
  costEndpoint,
  parseUsageCostSummary,
} from "@/panel/pages/quick-panel/cost/costModel";
import type { UsageCostSummary, UsageCostTotals } from "@/shared/utils/usageMoney";

function totals(overrides: Partial<UsageCostTotals> = {}): UsageCostTotals {
  return {
    requests: 0,
    reference: [],
    channel: [],
    legacy: [],
    savings: null,
    discount: null,
    comparableRequests: 0,
    legacyRequests: 0,
    ...overrides,
  };
}

function summary(overrides: Partial<UsageCostSummary> = {}): UsageCostSummary {
  return {
    currency: "USD",
    total: totals(),
    byModel: [],
    byProvider: [],
    buckets: [],
    ...overrides,
  };
}

describe("quick panel cost metrics", () => {
  it("keeps every priced record in the reference total while pairing only comparable records", () => {
    const metrics = buildQuickPanelCostMetrics(summary({
      total: totals({
        requests: 4,
        reference: [{ amount: 15, currency: "USD" }],
        channel: [{ amount: 7, currency: "USD" }],
        legacy: [{ amount: 3, currency: "USD" }],
        savings: { amount: 8, currency: "USD" },
        discount: 8 / 15,
        comparableRequests: 2,
        legacyRequests: 1,
      }),
    }));

    expect(metrics.reference).toEqual([{ amount: 15, currency: "USD" }]);
    expect(metrics.channel).toEqual([{ amount: 7, currency: "USD" }]);
    expect(metrics.discount).toBe(8 / 15);
    expect(metrics.hasDiscount).toBe(true);
    expect(metrics.comparableRequests).toBe(2);
    expect(metrics.totalRequests).toBe(4);
    expect(metrics.referenceState).toBe("known");
    expect(metrics.channelState).toBe("known");
  });

  it("omits the discount when the paired reference cost is zero", () => {
    const metrics = buildQuickPanelCostMetrics(summary({
      total: totals({
        requests: 2,
        reference: [{ amount: 0, currency: "USD" }],
        channel: [{ amount: 0, currency: "USD" }],
        discount: null,
        comparableRequests: 2,
      }),
    }));

    expect(metrics.discount).toBeNull();
    expect(metrics.hasDiscount).toBe(false);
    expect(metrics.referenceState).toBe("free");
    expect(metrics.channelState).toBe("free");
  });

  it("reports an unpriced reference and an unestimated channel instead of zero amounts", () => {
    const metrics = buildQuickPanelCostMetrics(summary({
      total: totals({
        requests: 3,
        reference: [],
        channel: [],
        legacy: [{ amount: 3, currency: "USD" }],
        legacyRequests: 3,
        discount: null,
      }),
    }));

    expect(metrics.reference).toEqual([]);
    expect(metrics.channel).toEqual([]);
    expect(metrics.referenceState).toBe("unknown");
    expect(metrics.channelState).toBe("unknown");
    expect(metrics.hasDiscount).toBe(false);
  });

  it("marks a channel with only zero amounts as confirmed free while the reference stays priced", () => {
    const metrics = buildQuickPanelCostMetrics(summary({
      total: totals({
        requests: 2,
        reference: [{ amount: 5, currency: "USD" }],
        channel: [{ amount: 0, currency: "USD" }],
        savings: { amount: 5, currency: "USD" },
        discount: 1,
        comparableRequests: 2,
      }),
    }));

    expect(metrics.channelState).toBe("free");
    expect(metrics.discount).toBe(1);
    expect(metrics.hasDiscount).toBe(true);
  });

  it("keeps amounts in their original currency when a display rate is missing", () => {
    const metrics = buildQuickPanelCostMetrics(summary({
      currency: "USD",
      total: totals({
        requests: 2,
        reference: [
          { amount: 10, currency: "USD" },
          { amount: 49, currency: "CNY" },
        ],
        channel: [{ amount: 7, currency: "USD" }],
        discount: 0.3,
        comparableRequests: 1,
      }),
    }));

    expect(metrics.reference).toEqual([
      { amount: 10, currency: "USD" },
      { amount: 49, currency: "CNY" },
    ]);
    expect(metrics.referenceState).toBe("known");
  });

  it("reports an empty state when the window carries no cost records", () => {
    const metrics = buildQuickPanelCostMetrics(summary());

    expect(metrics.totalRequests).toBe(0);
    expect(metrics.referenceState).toBe("empty");
    expect(metrics.channelState).toBe("empty");
    expect(metrics.hasDiscount).toBe(false);
  });
});

describe("quick panel cost payload parsing", () => {
  it("accepts a summary payload and normalizes the display currency", () => {
    const parsed = parseUsageCostSummary({
      currency: "CNY",
      total: {
        requests: 1,
        reference: [{ amount: 10, currency: "CNY" }],
        channel: [],
        legacy: [],
        savings: null,
        discount: null,
        comparableRequests: 0,
        legacyRequests: 0,
      },
      byModel: [],
      byProvider: [],
      buckets: [],
    });

    expect(parsed?.currency).toBe("CNY");
    expect(parsed?.total.reference).toEqual([{ amount: 10, currency: "CNY" }]);
  });

  it("falls back to USD for an unsupported currency and rejects a payload without totals", () => {
    expect(parseUsageCostSummary({ currency: "EUR", total: {} })?.currency).toBe("USD");
    expect(parseUsageCostSummary({ currency: "USD" })).toBeNull();
    expect(parseUsageCostSummary(null)).toBeNull();
  });

  it("builds one costs request per source and period", () => {
    expect(costEndpoint("gateway", "day")).toBe("/api/usage/costs?source=gateway&period=day");
    expect(costEndpoint("local", "all")).toBe("/api/usage/costs?source=local&period=all");
  });
});
