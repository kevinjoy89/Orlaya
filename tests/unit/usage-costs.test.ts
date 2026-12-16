import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/db/repos/usageExchangeRates.js", () => ({ getUsageExchangeRates: vi.fn() }));

const previousDataDir = process.env.DATA_DIR;
const timestamp = new Date(2026, 5, 17, 12).toISOString();
const day = "2026-06-17";
let dataDir: string;
let adapter: Awaited<ReturnType<typeof import("@/lib/db/driver.js").getAdapter>>;
let costs: typeof import("@/lib/db/repos/usageCostsRepo.js");
let settings: typeof import("@/lib/db/repos/settingsRepo.js");
let exchange: typeof import("@/lib/db/repos/usageExchangeRates.js");

function charge(amount: number, currency = "USD") {
  return { amount, rate: { currency, model: "openai/gpt-5", source: "fixture" } };
}

beforeAll(async () => {
  dataDir = await mkdtemp(join(tmpdir(), "orlaya-usage-costs-"));
  process.env.DATA_DIR = dataDir;
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  costs = await import("@/lib/db/repos/usageCostsRepo.js");
  settings = await import("@/lib/db/repos/settingsRepo.js");
  exchange = await import("@/lib/db/repos/usageExchangeRates.js");
});

beforeEach(async () => {
  adapter.run("DELETE FROM agent_usage_events");
  adapter.run("DELETE FROM usageHistory");
  await settings.updateSettings({ usageCostCurrency: "USD" });
  vi.mocked(exchange.getUsageExchangeRates).mockResolvedValue(new Map([[day, { date: day, cnyPerUsd: 7 }]]));

  const addGateway = (detailId: string, provider: string, reference: ReturnType<typeof charge> | null, channel: ReturnType<typeof charge> | null) => {
    adapter.run("INSERT INTO usageHistory(timestamp, provider, model, requestDetailId, costSnapshot) VALUES (?, ?, ?, ?, ?)",
      [timestamp, provider, "gpt-5", detailId, JSON.stringify({ reference, channel })]);
  };
  addGateway("paid", "funtoken-api", charge(10), charge(49, "CNY"));
  const { id: gatewayId } = adapter.get("SELECT id FROM usageHistory WHERE requestDetailId = 'paid'");
  addGateway("free", "cline", charge(5), charge(0));
  addGateway("unknown", "codex", charge(100), null);
  adapter.run("INSERT INTO usageHistory(timestamp, provider, model, requestDetailId, cost) VALUES (?, ?, ?, ?, ?)",
    [timestamp, "openai", "gpt-5", "old", 3]);
  adapter.run(`INSERT INTO agent_usage_events(dedupeKey, tool, model, timestamp, dateKey, matchedUhId,
    createdAt, costSnapshot) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ["matched", "codex", "gpt-5", timestamp, day, gatewayId, timestamp, JSON.stringify({ reference: charge(11), channel: null })]);
});

afterAll(async () => {
  if (previousDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = previousDataDir;
  await rm(dataDir, { recursive: true, force: true });
});

it("aggregates only paired requests in the discount and keeps every known reference cost", async () => {
  const usd = await costs.getUsageCostSummary("gateway", {});
  expect(usd.total).toMatchObject({
    requests: 4,
    comparableRequests: 2,
    legacyRequests: 1,
    reference: [{ amount: 115, currency: "USD" }],
    channel: [{ amount: 7, currency: "USD" }],
    legacy: [{ amount: 3, currency: "USD" }],
    savings: { amount: 8, currency: "USD" },
    discount: 8 / 15,
  });
  expect(usd.byModel.find((model) => model.key === "openai/gpt-5")).toMatchObject({
    totals: { requests: 3 },
    providers: expect.arrayContaining([
      expect.objectContaining({ key: "funtoken-api", totals: expect.objectContaining({ discount: 0.3 }) }),
      expect.objectContaining({ key: "cline", totals: expect.objectContaining({ discount: 1 }) }),
    ]),
  });

  await settings.updateSettings({ usageCostCurrency: "CNY" });
  const cny = await costs.getUsageCostSummary("gateway", {});
  expect(cny.total.reference).toEqual([{ amount: 805, currency: "CNY" }]);
  expect(cny.total.channel).toEqual([{ amount: 49, currency: "CNY" }]);
  expect(cny.total.savings).toEqual({ amount: 56, currency: "CNY" });
  expect(cny.total.discount).toBe(usd.total.discount);
});

it("reuses a reconciled gateway snapshot and preserves original currencies while offline", async () => {
  const gateway = await costs.getUsageCostDetails("gateway", ["paid", "missing", "old"]);
  const { id: localId } = adapter.get("SELECT id FROM agent_usage_events WHERE dedupeKey = 'matched'");
  const local = await costs.getUsageCostDetails("local", [localId]);
  expect(local.get(localId)).toEqual(gateway.get("paid"));
  expect(gateway.has("missing")).toBe(false);
  expect(gateway.get("old")?.legacy).toEqual({ amount: 3, currency: "USD" });

  vi.mocked(exchange.getUsageExchangeRates).mockResolvedValue(new Map());
  await settings.updateSettings({ usageCostCurrency: "CNY" });
  const offline = await costs.getUsageCostSummary("gateway", {});
  expect(offline.total.channel).toEqual(expect.arrayContaining([{ amount: 49, currency: "CNY" }, { amount: 0, currency: "USD" }]));
  expect(offline.total.comparableRequests).toBe(1);
  expect(offline.total.discount).toBe(1);
  expect(offline.total.savings).toEqual({ amount: 5, currency: "USD" });
  expect((await costs.getUsageCostDetails("gateway", ["paid"])).get("paid")?.discount).toBeNull();
});

it("serves the selected source and can attach pricing to paginated usage details", async () => {
  const summary = await import("@/server/routes/api/usage/costs/route");
  const detail = await import("@/server/routes/api/agent-usage/events/route");
  const invalid = await summary.GET(new Request("http://localhost/api/usage/costs?source=both"));
  expect(invalid.status).toBe(400);
  const local = await summary.GET(new Request("http://localhost/api/usage/costs?source=local&period=all"));
  expect(await local.json()).toMatchObject({ total: { requests: 1, comparableRequests: 1 } });
  const records = await detail.GET(new Request("http://localhost/api/agent-usage/events?period=all&withCosts=1"));
  expect(await records.json()).toMatchObject({ total: 1, events: [{ pricing: { discount: 0.3 } }] });
});

it("reuses snapshotted rates, respects free cache reads and counts inclusive reasoning once", async () => {
  const { recalculateUsageCostSnapshot } = await import("@/lib/db/repos/usageCostSnapshot.js");
  const reference = { ...charge(0), rate: {
    currency: "USD" as const, source: "fixture", model: "openai/gpt-5",
    rates: { input: 1, cached: 0, cache_creation: 2, output: 8, reasoning: 4 },
    tiers: [{ aboveInputTokens: 150_000, rates: { input: 2, cached: 0, cache_creation: 4, output: 16, reasoning: 8 } }],
  } };
  const tokens = { prompt_tokens: 200_000, cached_tokens: 50_000, cache_creation_input_tokens: 50_000,
    completion_tokens: 60_000, reasoning_tokens: 20_000 };
  const inclusive = recalculateUsageCostSnapshot({ reference, channel: null }, tokens);
  expect(inclusive.reference?.amount).toBeCloseTo(1.2);
  expect(inclusive.reference?.aboveInputTokens).toBe(150_000);
  const exclusive = recalculateUsageCostSnapshot({ reference, channel: null }, { ...tokens, reasoning_tokens_included: false });
  expect(exclusive.reference?.amount).toBeCloseTo(1.52);
});

it("groups verified model aliases and keeps each channel's raw-model totals", async () => {
  adapter.run("DELETE FROM agent_usage_events");
  adapter.run("DELETE FROM usageHistory");
  for (const [model, provider, amount] of [["gpt-5", "openai", 10], ["openai/gpt-5", "openrouter", 20]] as const) {
    adapter.run("INSERT INTO usageHistory(timestamp, provider, model, costSnapshot) VALUES (?, ?, ?, ?)",
      [timestamp, provider, model, JSON.stringify({ reference: charge(amount), channel: charge(amount / 2) })]);
  }
  const result = await costs.getUsageCostSummary("gateway", {});
  expect(result.byModel).toHaveLength(1);
  expect(result.byModel[0]).toMatchObject({ key: "openai/gpt-5", totals: { requests: 2 },
    models: ["gpt-5", "openai/gpt-5"], providers: expect.arrayContaining([
      expect.objectContaining({ key: "openai", totals: expect.objectContaining({ requests: 1 }) }),
      expect.objectContaining({ key: "openrouter", totals: expect.objectContaining({ requests: 1 }) }),
    ]) });
});

it("inherits a matched gateway snapshot including unknown fields and legacy amounts", async () => {
  const gatewayId = adapter.get("SELECT id FROM usageHistory WHERE requestDetailId = 'paid'").id;
  adapter.run("UPDATE usageHistory SET costSnapshot = ? WHERE id = ?",
    [JSON.stringify({ reference: null, channel: charge(7) }), gatewayId]);
  const localId = adapter.get("SELECT id FROM agent_usage_events WHERE dedupeKey = 'matched'").id;
  const gateway = (await costs.getUsageCostDetails("gateway", ["paid"])).get("paid");
  expect((await costs.getUsageCostDetails("local", [localId])).get(localId)).toEqual(gateway);
  adapter.run("UPDATE usageHistory SET provider = 'openai', costSnapshot = NULL, cost = 3 WHERE id = ?", [gatewayId]);
  expect((await costs.getUsageCostDetails("local", [localId])).get(localId))
    .toEqual((await costs.getUsageCostDetails("gateway", ["paid"])).get("paid"));
});

it("preserves historical estimates without adding them to reference prices or discounts", async () => {
  const summary = await costs.getUsageCostSummary("gateway", { bucketKind: "hour" });
  expect(summary.total.estimate).toEqual([{ amount: 118, currency: "USD" }]);
  expect(summary.total.reference).toEqual([{ amount: 115, currency: "USD" }]);
  expect(summary.buckets[0].totals.estimate).toEqual([{ amount: 118, currency: "USD" }]);
  expect(summary.total.discount).toBe(8 / 15);
});

it("returns separate account, API key and endpoint costs without exposing credentials", async () => {
  adapter.run("DELETE FROM agent_usage_events");
  adapter.run("DELETE FROM usageHistory");
  const keys = ["sk-first-secret-1234", "sk-second-secret-5678"];
  for (let index = 0; index < 2; index++) {
    adapter.run("INSERT INTO providerConnections(id, provider, name, authType, data, createdAt, updatedAt) VALUES (?, 'openai', ?, 'apikey', '{}', ?, ?)",
      ["cost-account-" + index, "Cost account " + index, timestamp, timestamp]);
    adapter.run("INSERT INTO apiKeys(id, key, name, createdAt) VALUES (?, ?, ?, ?)", ["cost-key-" + index, keys[index], "Cost key " + index, timestamp]);
    adapter.run("INSERT INTO usageHistory(timestamp, model, provider, connectionId, apiKey, endpoint, costSnapshot) VALUES (?, 'gpt-5', 'openai', ?, ?, ?, ?)",
      [timestamp, "cost-account-" + index, keys[index], index ? "/v1/responses" : "/v1/chat/completions",
        JSON.stringify({ reference: charge(10 + index), channel: charge(5 + index) })]);
  }
  const summary = await costs.getUsageCostSummary("gateway", {});
  expect(summary.byAccount.map((row) => row.totals.reference[0].amount)).toEqual([10, 11]);
  expect(summary.byApiKey.map((row) => row.totals.reference[0].amount)).toEqual([10, 11]);
  expect(summary.byEndpoint.map((row) => row.totals.reference[0].amount)).toEqual([10, 11]);
  expect(summary.byAccount[0].items[0]).toMatchObject({ model: "gpt-5", provider: "openai", totals: { requests: 1 } });
  for (const key of keys) expect(JSON.stringify(summary)).not.toContain(key);
});


it("keeps unknown historical currencies and never counts a backfilled estimate twice", async () => {
  adapter.run("UPDATE usageHistory SET cost = 900, costSnapshot = ? WHERE requestDetailId = 'old'",
    [JSON.stringify({ legacy: true, reference: charge(2), channel: null })]);
  adapter.run("INSERT INTO usageHistory(timestamp, provider, model, requestDetailId, cost) VALUES (?, 'funtoken-api', 'unknown', 'unknown-unit', 4)", [timestamp]);
  const summary = await costs.getUsageCostSummary("gateway", {});
  expect(summary.total.reference).toEqual([{ amount: 117, currency: "USD" }]);
  expect(summary.total.estimate).toEqual([{ amount: 117, currency: "USD" }, { amount: 4, currency: null }]);
  expect(summary.total.legacy).toEqual([{ amount: 900, currency: "USD" }, { amount: 4, currency: null }]);
  expect(summary.total.discount).toBe(8 / 15);
  expect(summary.byRawModel.find((group) => group.key === "gpt-5")?.totals.requests).toBe(4);
});
