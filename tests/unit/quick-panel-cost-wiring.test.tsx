import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { createUsageCostStore } from "@/panel/pages/quick-panel/cost/costStore";
import { useUsageCost } from "@/panel/pages/quick-panel/cost/useUsageCost";
import type { UsageCostSummary } from "@/shared/utils/usageMoney";

function summary(requests: number): UsageCostSummary {
  return {
    currency: "USD",
    total: {
      requests,
      reference: [{ amount: requests, currency: "USD" }],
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
  };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("quick panel cost store selection wiring", () => {
  it("reloads on a period change and keeps the source", async () => {
    const fetchSummary = vi.fn(async (_source: string, period: string) =>
      summary(period === "week" ? 7 : 1),
    );
    const store = createUsageCostStore({ fetchSummary });

    await store.load("gateway", "day");
    await store.load("gateway", "week");

    expect(fetchSummary.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ["gateway", "day"],
      ["gateway", "week"],
    ]);
    expect(store.getState().summary?.total.requests).toBe(7);
  });

  it("reloads on a source change and keeps the period", async () => {
    const fetchSummary = vi.fn(async (source: string) => summary(source === "local" ? 5 : 1));
    const store = createUsageCostStore({ fetchSummary });

    await store.load("gateway", "month");
    await store.load("local", "month");

    expect(fetchSummary.mock.calls.map((call) => call.slice(0, 2))).toEqual([
      ["gateway", "month"],
      ["local", "month"],
    ]);
    expect(store.getState()).toMatchObject({ source: "local", period: "month" });
  });

  it("drops data and in-flight work when the session locks", async () => {
    let resolve!: (value: UsageCostSummary) => void;
    const fetchSummary = vi.fn(() => new Promise<UsageCostSummary>((res) => {
      resolve = res;
    }));
    const store = createUsageCostStore({ fetchSummary });
    const loading = store.load("gateway", "day");

    store.clear();
    resolve(summary(3));
    await loading;
    await flush();

    expect(store.getState()).toMatchObject({ status: "loading", summary: null });
  });

  it("is exported as a hook so the page can bind the store lifecycle", () => {
    expect(typeof useUsageCost).toBe("function");
  });
});

describe("quick panel cost section inside the overview", () => {
  it("renders the reference cost headline through the cost slot", async () => {
    const { OverviewPage } = await import("@/panel/pages/quick-panel/OverviewPage");
    const { CostSection } = await import("@/panel/pages/quick-panel/cost/CostSection");
    const { parseTraySummary } = await import("@/panel/pages/quick-panel/overview");

    const html = renderToStaticMarkup(
      <OverviewPage
        locale="en"
        state={{
          source: "gateway",
          period: "day",
          status: "ready",
          summary: parseTraySummary({
            day: { requests: 1, prompt: 10, completion: 5, cached: 0, errors: 0 },
            week: { requests: 1, prompt: 10, completion: 5, cached: 0, errors: 0 },
            month: { requests: 1, prompt: 10, completion: 5, cached: 0, errors: 0 },
            year: { requests: 1, prompt: 10, completion: 5, cached: 0, errors: 0 },
            all: { requests: 1, prompt: 10, completion: 5, cached: 0, errors: 0 },
          }),
          summarySource: "gateway",
          error: false,
        }}
        onSelectSource={() => {}}
        onSelectPeriod={() => {}}
        slots={{
          cost: (
            <CostSection
              locale="en"
              variant="overview"
              state={{
                source: "gateway",
                period: "day",
                status: "ready",
                summary: summary(1),
                error: false,
              }}
            />
          ),
        }}
      />,
    );

    expect(html).toContain('data-slot="cost"');
    expect(html).toContain('data-testid="qp-cost-reference"');
    expect(html).toContain("$1.00");
  });
});

describe("quick panel cost wiring guards", () => {
  it("loads one cost summary for the overview selection and renders it in the cost slot", async () => {
    const { readFileSync } = await import("node:fs");
    const { dirname, join, resolve } = await import("node:path");
    const { fileURLToPath } = await import("node:url");
    const repo = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
    const page = readFileSync(join(repo, "src/panel/pages/quick-panel/QuickPanelPage.tsx"), "utf8");

    expect(page).toContain("useUsageCost(");
    expect(page).toContain("enabled: state.status === \"ready\"");
    expect(page).toContain("source: overview.state.source");
    expect(page).toContain("period: overview.state.period");
    expect(page).toContain("slots={{");
    expect(page).toContain("cost: (");
    expect(page).toContain("<CostSection");
    expect(page).toContain('variant="overview"');

    expect(page).toContain('activeTab === "usage"');
    expect(page).toContain("<UsageCostPanel");
    expect(page).toContain("state={cost.state}");

    const hook = readFileSync(join(repo, "src/panel/pages/quick-panel/cost/useUsageCost.ts"), "utf8");
    expect(hook).toContain("store.load(source, period)");
    expect(hook).toContain("store.clear()");
    expect(hook).toContain("fetchUsageCostSummary(");
  });
});
