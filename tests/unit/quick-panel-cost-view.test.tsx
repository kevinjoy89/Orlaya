import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { CostSection } from "@/panel/pages/quick-panel/cost/CostSection";
import type { UsageCostState } from "@/panel/pages/quick-panel/cost/costStore";
import type { UsageCostTotals } from "@/shared/utils/usageMoney";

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

function state(overrides: Partial<UsageCostTotals> = {}, currency: "USD" | "CNY" = "USD"): UsageCostState {
  return {
    source: "gateway",
    period: "day",
    status: "ready",
    summary: {
      currency,
      total: totals(overrides),
      byModel: [],
      byProvider: [],
      buckets: [],
    },
    error: false,
  };
}

function render(props: Partial<Parameters<typeof CostSection>[0]> = {}) {
  return renderToStaticMarkup(
    <CostSection
      locale="en"
      state={state({
        requests: 4,
        reference: [{ amount: 15, currency: "USD" }],
        channel: [{ amount: 7, currency: "USD" }],
        savings: { amount: 8, currency: "USD" },
        discount: 0.4666,
        comparableRequests: 2,
      })}
      {...props}
    />,
  );
}

describe("quick panel cost section", () => {
  it("shows the reference cost as the overview headline amount", () => {
    const html = render({ variant: "overview" });

    expect(html).toContain('data-testid="qp-cost-reference"');
    expect(html).toContain("$15.00");
    expect(html).toContain("Reference Cost");
    expect(html).not.toContain("Channel Cost");
  });

  it("shows the channel cost, discount ratio and comparable count on the usage variant", () => {
    const html = render({ variant: "usage" });

    expect(html).toContain('data-testid="qp-cost-channel"');
    expect(html).toContain("$7.00");
    expect(html).toContain("Channel Cost");
    expect(html).toContain('data-testid="qp-cost-discount"');
    expect(html).toContain("0.533×");
    expect(html).toContain('data-testid="qp-cost-comparable"');
    expect(html).toContain("2 / 4");
  });

  it("omits the discount when the comparable reference cost is zero", () => {
    const html = render({
      variant: "usage",
      state: state({
        requests: 2,
        reference: [{ amount: 0, currency: "USD" }],
        channel: [{ amount: 0, currency: "USD" }],
        discount: null,
        comparableRequests: 2,
      }),
    });

    expect(html).toContain("Confirmed free");
    expect(html).toContain('data-testid="qp-cost-discount"');
    expect(html).toContain("—");
    expect(html).not.toContain("×<");
  });

  it("distinguishes an unavailable reference price from an unestimated channel cost", () => {
    const unpriced = render({
      variant: "overview",
      state: state({ requests: 3, legacyRequests: 3 }),
    });
    expect(unpriced).toContain("No reference price");
    expect(unpriced).not.toContain("$0.00");

    const unestimated = render({
      variant: "usage",
      state: state({ requests: 3, reference: [{ amount: 5, currency: "USD" }], comparableRequests: 0 }),
    });
    expect(unestimated).toContain("Cannot estimate");
    expect(unestimated).not.toContain("$0.00");
  });

  it("keeps a recorded foreign amount in its own currency when no rate is available", () => {
    const html = render({
      variant: "overview",
      state: state({ requests: 1, reference: [{ amount: 49, currency: "CNY" }] }, "USD"),
    });

    expect(html).toContain("¥49.00");
    expect(html).not.toContain("$49.00");
  });

  it("renders an empty cost state without inventing amounts", () => {
    const html = render({ variant: "usage", state: state() });

    expect(html).toContain('data-state="empty"');
    expect(html).toContain("No cost data");
    expect(html).not.toContain("$0.00");
  });

  it("keeps the loading and error states distinct from an empty summary", () => {
    const loading = renderToStaticMarkup(
      <CostSection locale="en" variant="usage" state={{ ...state(), status: "loading", summary: null }} />,
    );
    const failed = renderToStaticMarkup(
      <CostSection locale="en" variant="usage" state={{ ...state(), status: "error", summary: null, error: true }} />,
    );

    expect(loading).toContain('data-state="loading"');
    expect(loading).toContain("Loading cost…");
    expect(failed).toContain('data-state="error"');
    expect(failed).toContain("load cost");
  });

  it("annotates the exchange rate date that converted the displayed amounts", () => {
    const html = render({
      variant: "usage",
      state: {
        source: "gateway",
        period: "day",
        status: "ready",
        summary: {
          currency: "CNY",
          rateDates: ["2026-06-15"],
          total: totals({
            requests: 1,
            reference: [{ amount: 70, currency: "CNY" }],
            channel: [{ amount: 49, currency: "CNY" }],
            discount: 0.3,
            comparableRequests: 1,
          }),
          byModel: [],
          byProvider: [],
          buckets: [],
        },
        error: false,
      },
    });

    expect(html).toContain('data-testid="qp-cost-rate-date"');
    expect(html).toContain("2026-06-15");
    expect(html).toContain("Exchange rate date");
  });

  it("renders every label in Simplified Chinese", () => {
    const cost = state({
      requests: 2,
      reference: [{ amount: 5, currency: "USD" }],
      channel: [{ amount: 0, currency: "USD" }],
      discount: 1,
      comparableRequests: 2,
    });
    const overview = renderToStaticMarkup(
      <CostSection locale="zh-CN" variant="overview" state={cost} />,
    );
    const usage = renderToStaticMarkup(
      <CostSection locale="zh-CN" variant="usage" state={cost} />,
    );

    expect(overview).toContain("参考成本");
    expect(usage).toContain("渠道成本");
    expect(usage).toContain("渠道折扣");
    expect(usage).toContain("可比较");
    expect(usage).toContain("确认免费");
  });
});
