import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { UsageCostPanel } from "@/panel/pages/quick-panel/cost/UsageCostPanel";
import type { UsageCostSummary } from "@/shared/utils/usageMoney";

function summary(overrides: Partial<UsageCostSummary> = {}): UsageCostSummary {
  return {
    currency: "USD",
    total: {
      requests: 4,
      reference: [{ amount: 15, currency: "USD" }],
      channel: [{ amount: 7, currency: "USD" }],
      legacy: [],
      savings: { amount: 8, currency: "USD" },
      discount: 8 / 15,
      comparableRequests: 2,
      legacyRequests: 0,
    },
    byModel: [],
    byProvider: [],
    buckets: [],
    ...overrides,
  };
}

describe("quick panel usage cost panel", () => {
  it("shows the channel cost, discount and comparable count of the current selection", () => {
    const html = renderToStaticMarkup(
      <UsageCostPanel
        locale="en"
        source="gateway"
        period="week"
        state={{ source: "gateway", period: "week", status: "ready", summary: summary(), error: false }}
      />,
    );

    expect(html).toContain('data-testid="qp-usage-cost-detail"');
    expect(html).toContain("$7.00");
    expect(html).toContain("0.467×");
    expect(html).toContain("2 / 4");
    // The usage hero already shows the reference cost, so this block adds the
    // channel figures only and never repeats the headline
    expect(html).not.toContain('data-testid="qp-cost-reference"');
    expect(html).toContain('data-source="gateway"');
    expect(html).toContain('data-period="week"');
  });

  it("never renders the gateway amounts for the local source", () => {
    const html = renderToStaticMarkup(
      <UsageCostPanel
        locale="en"
        source="local"
        period="day"
        state={{
          source: "gateway",
          period: "day",
          status: "ready",
          summary: summary(),
          error: false,
        }}
      />,
    );

    expect(html).toContain('data-source="local"');
    expect(html).not.toContain("$7.00");
    expect(html).toContain('data-state="loading"');
  });

  it("shows the reference and channel figures of the local source once they match", () => {
    const html = renderToStaticMarkup(
      <UsageCostPanel
        locale="en"
        source="local"
        period="day"
        state={{
          source: "local",
          period: "day",
          status: "ready",
          summary: summary({
            currency: "CNY",
            total: {
              requests: 1,
              reference: [{ amount: 70, currency: "CNY" }],
              channel: [{ amount: 49, currency: "CNY" }],
              legacy: [],
              savings: { amount: 21, currency: "CNY" },
              discount: 0.3,
              comparableRequests: 1,
              legacyRequests: 0,
            },
          }),
          error: false,
        }}
      />,
    );

    expect(html).toContain("¥49.00");
    expect(html).toContain("0.7×");
    expect(html).toContain("1 / 1");
  });
});

describe("quick panel usage cost wiring guards", () => {
  it("keeps the channel cost panel independent from the usage page implementation", async () => {
    const { readFileSync } = await import("node:fs");
    const { dirname, join, resolve } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const panel = readFileSync(
      join(repo, "src/panel/pages/quick-panel/cost/UsageCostPanel.tsx"),
      "utf8",
    );

    // The panel reads the shared cost state only; it never fetches or prices
    expect(panel).toContain("CostSection");
    expect(panel).not.toContain("fetch(");
    expect(panel).not.toContain("formatUsageMoney");
    expect(panel).toContain("state.source === source && state.period === period");
  });
});

it("styles the channel cost block so it separates from the usage hero", async () => {
  const { readFileSync } = await import("node:fs");
  const { dirname, join, resolve } = await import("node:path");
  const { fileURLToPath } = await import("node:url");
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
  const css = readFileSync(join(repo, "src/panel/pages/quick-panel/cost/cost.css"), "utf8");

  expect(css).toMatch(/\.qp-usage-cost-panel\s*\{[^}]*border-top/);
  expect(css).toMatch(/\.qp-cost-figure\s*\{[^}]*font-size/);
});
