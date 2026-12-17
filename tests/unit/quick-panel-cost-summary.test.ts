import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

// The quick panel reuses the shared cost repository instead of recalculating
// prices. These cases replay the scenarios the acceptance criteria name:
// partially missing prices, a confirmed free channel, an unamortizable
// subscription fee, records saved before reference pricing and a cross-currency
// pair whose display rate is unavailable.
vi.mock("@/lib/db/repos/usageExchangeRates.js", () => ({ getUsageExchangeRates: vi.fn() }));

const previousDataDir = process.env.DATA_DIR;
const timestamp = new Date(2026, 5, 17, 12).toISOString();
const day = "2026-06-17";
let dataDir: string;
let adapter: Awaited<ReturnType<typeof import("@/lib/db/driver.js").getAdapter>>;
let costs: typeof import("@/lib/db/repos/usageCostsRepo.js");
let settings: typeof import("@/lib/db/repos/settingsRepo.js");
let exchange: typeof import("@/lib/db/repos/usageExchangeRates.js");
let buildQuickPanelCostMetrics: typeof import("@/panel/pages/quick-panel/cost/costModel").buildQuickPanelCostMetrics;

function charge(amount: number, currency = "USD") {
  return { amount, rate: { currency, model: "openai/gpt-5", source: "fixture" } };
}

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "orlaya-quick-panel-cost-"));
  process.env.DATA_DIR = dataDir;
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  costs = await import("@/lib/db/repos/usageCostsRepo.js");
  settings = await import("@/lib/db/repos/settingsRepo.js");
  exchange = await import("@/lib/db/repos/usageExchangeRates.js");
  ({ buildQuickPanelCostMetrics } = await import("@/panel/pages/quick-panel/cost/costModel"));
});

beforeEach(async () => {
  adapter.run("DELETE FROM agent_usage_events");
  adapter.run("DELETE FROM usageHistory");
  await settings.updateSettings({ usageCostCurrency: "USD" });
  vi.mocked(exchange.getUsageExchangeRates).mockResolvedValue(new Map([[day, { date: day, cnyPerUsd: 7 }]]));

  const add = (detailId: string, provider: string, reference: unknown, channel: unknown) =>
    adapter.run(
      "INSERT INTO usageHistory(timestamp, provider, model, requestDetailId, costSnapshot) VALUES (?, ?, 'gpt-5', ?, ?)",
      [timestamp, provider, detailId, JSON.stringify({ reference, channel })],
    );
  // Both costs are known and comparable
  add("paired", "openai", charge(10), charge(7));
  // The channel is confirmed free
  add("free", "cline", charge(5), charge(0));
  // A subscription fee cannot be amortized onto one request
  add("subscription", "codex", charge(20), null);
  // A recorded amount saved before reference pricing
  adapter.run(
    "INSERT INTO usageHistory(timestamp, provider, model, requestDetailId, cost) VALUES (?, 'openai', 'gpt-5', 'legacy', 3)",
    [timestamp],
  );
});

afterAll(async () => {
  if (previousDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = previousDataDir;
  await rm(dataDir, { recursive: true, force: true });
});

it("keeps every priced record in the reference total and pairs only comparable records", async () => {
  const summary = await costs.getUsageCostSummary("gateway", {});
  const metrics = buildQuickPanelCostMetrics(summary);

  expect(metrics.totalRequests).toBe(4);
  expect(metrics.comparableRequests).toBe(2);
  expect(metrics.reference).toEqual([{ amount: 35, currency: "USD" }]);
  expect(metrics.channel).toEqual([{ amount: 7, currency: "USD" }]);
  expect(metrics.discount).toBeCloseTo(8 / 15);
  expect(metrics.hasDiscount).toBe(true);
  expect(metrics.legacyRequests).toBe(1);
});

it("separates a confirmed free channel from a subscription fee it cannot estimate", async () => {
  adapter.run("DELETE FROM usageHistory WHERE requestDetailId = 'paired'");
  adapter.run("DELETE FROM usageHistory WHERE requestDetailId = 'legacy'");
  const summary = await costs.getUsageCostSummary("gateway", {});
  const metrics = buildQuickPanelCostMetrics(summary);

  expect(metrics.referenceState).toBe("known");
  // The free record carries a zero channel amount while the subscription one has none
  expect(metrics.channelState).toBe("free");
  expect(metrics.channel).toEqual([{ amount: 0, currency: "USD" }]);
  expect(metrics.comparableRequests).toBe(1);
});

it("shows no discount when every paired reference cost is zero", async () => {
  adapter.run("DELETE FROM usageHistory WHERE requestDetailId != 'free'");
  adapter.run("UPDATE usageHistory SET costSnapshot = ? WHERE requestDetailId = 'free'",
    [JSON.stringify({ reference: charge(0), channel: charge(0) })]);
  const metrics = buildQuickPanelCostMetrics(await costs.getUsageCostSummary("gateway", {}));

  expect(metrics.referenceState).toBe("free");
  expect(metrics.channelState).toBe("free");
  expect(metrics.discount).toBeNull();
  expect(metrics.hasDiscount).toBe(false);
});

it("keeps the recorded original currency when the display rate for that day is missing", async () => {
  vi.mocked(exchange.getUsageExchangeRates).mockResolvedValue(new Map());
  adapter.run("DELETE FROM usageHistory WHERE requestDetailId != 'paired'");
  adapter.run("UPDATE usageHistory SET costSnapshot = ? WHERE requestDetailId = 'paired'",
    [JSON.stringify({ reference: charge(49, "CNY"), channel: charge(10, "USD") })]);
  const metrics = buildQuickPanelCostMetrics(await costs.getUsageCostSummary("gateway", {}));

  expect(metrics.reference).toEqual([{ amount: 49, currency: "CNY" }]);
  expect(metrics.channel).toEqual([{ amount: 10, currency: "USD" }]);
  expect(metrics.discount).toBeNull();
  expect(metrics.hasDiscount).toBe(false);
});

it("converts both costs to the global display currency with the usage-day rate", async () => {
  await settings.updateSettings({ usageCostCurrency: "CNY" });
  const summary = await costs.getUsageCostSummary("gateway", {});
  const metrics = buildQuickPanelCostMetrics(summary);

  expect(metrics.currency).toBe("CNY");
  expect(metrics.reference).toEqual([{ amount: 245, currency: "CNY" }]);
  expect(metrics.channel).toEqual([{ amount: 49, currency: "CNY" }]);
  expect(metrics.discount).toBeCloseTo(8 / 15);
});

it("reports an empty state when the selected window holds no cost records", async () => {
  const summary = await costs.getUsageCostSummary("gateway", { startDate: "2030-01-01", endDate: "2030-01-02" });
  const metrics = buildQuickPanelCostMetrics(summary);

  expect(metrics.totalRequests).toBe(0);
  expect(metrics.referenceState).toBe("empty");
  expect(metrics.channelState).toBe("empty");
  expect(metrics.hasDiscount).toBe(false);
});

it("dates the exchange rate that converted the displayed amounts, including the fallback day", async () => {
  vi.mocked(exchange.getUsageExchangeRates).mockResolvedValue(new Map([[day, { date: "2026-06-15", cnyPerUsd: 7 }]]));
  await settings.updateSettings({ usageCostCurrency: "CNY" });
  adapter.run("DELETE FROM usageHistory WHERE requestDetailId != 'paired'");

  const summary = await costs.getUsageCostSummary("gateway", {});

  expect(summary.rateDates).toEqual(["2026-06-15"]);
  expect(buildQuickPanelCostMetrics(summary).exchangeDates).toEqual(["2026-06-15"]);
});

it("omits the exchange date when every amount already uses the display currency", async () => {
  const summary = await costs.getUsageCostSummary("gateway", {});

  expect(summary.rateDates).toEqual([]);
  expect(buildQuickPanelCostMetrics(summary).exchangeDates).toEqual([]);
});

it("keeps the local source on its own records and inherits a matched gateway snapshot", async () => {
  const { id: gatewayId } = adapter.get("SELECT id FROM usageHistory WHERE requestDetailId = 'paired'");
  adapter.run(
    `INSERT INTO agent_usage_events(dedupeKey, tool, model, timestamp, dateKey, matchedUhId, createdAt, costSnapshot)
     VALUES ('matched-cost', 'codex', 'gpt-5', ?, ?, ?, ?, ?)`,
    [timestamp, day, gatewayId, timestamp, JSON.stringify({ reference: charge(11), channel: null })],
  );

  const local = buildQuickPanelCostMetrics(await costs.getUsageCostSummary("local", {}));
  const gateway = buildQuickPanelCostMetrics(await costs.getUsageCostSummary("gateway", {}));

  // The matched record reuses the gateway snapshot instead of adding a second cost
  expect(local.totalRequests).toBe(1);
  expect(local.reference).toEqual([{ amount: 10, currency: "USD" }]);
  expect(local.channel).toEqual([{ amount: 7, currency: "USD" }]);
  expect(local.discount).toBeCloseTo(0.3);
  expect(gateway.totalRequests).toBe(4);
  expect(gateway.reference).not.toEqual(local.reference);
});
