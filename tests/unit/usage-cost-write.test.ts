import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

let directory: string;
let database: typeof import("@/lib/db/index.js");
let adapter: Awaited<ReturnType<typeof import("@/lib/db/driver.js").getAdapter>>;
const originalDir = process.env.DATA_DIR;
const model = "gpt-4o";
const timestamp = new Date().toISOString();

async function syncRates(input: number) {
  const feed = { openai: { models: { [model]: { cost: { input, output: 2 } } } } };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(feed)));
  try {
    expect((await database.syncModelsDevPricing(true)).success).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
}

beforeAll(async () => {
  directory = mkdtempSync(join(tmpdir(), "orlaya-cost-write-"));
  process.env.DATA_DIR = directory;
  vi.resetModules();
  database = await import("@/lib/db/index.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
});

afterAll(() => {
  if (directory) rmSync(directory, { recursive: true, force: true });
  if (originalDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDir;
});

it("stores exact request links and distinguishes metered, subscription, and missing usage", async () => {
  await syncRates(1);
  const { saveRequestUsage } = await import("@/lib/db/repos/usageRepo.js");
  const api = await database.createProviderConnection({ provider: "openai", authType: "apikey", apiKey: "test-key" });
  const subscription = await database.createProviderConnection({ provider: "openai", authType: "oauth", email: "test@example.invalid" });
  const usage = { model, provider: "openai", timestamp, tokens: { prompt_tokens: 500_000, completion_tokens: 0 } };
  for (const [requestDetailId, connectionId, endpoint] of [
    ["unfilled-link", api.id, null],
    ["api-link", api.id, "/v1/chat/completions"],
    ["subscription-link", subscription.id, "/v1/chat/completions"],
  ]) {
    await saveRequestUsage({ ...usage, requestDetailId, connectionId, endpoint });
  }
  await saveRequestUsage({ ...usage, requestDetailId: "missing-tokens", connectionId: api.id, tokens: {} });

  const row = (id: string) => {
    const result = adapter.get("SELECT endpoint, costSnapshot FROM usageHistory WHERE requestDetailId = ?", [id]);
    return { endpoint: result.endpoint, costs: JSON.parse(result.costSnapshot) };
  };
  expect(row("unfilled-link").endpoint).toBeNull();
  expect(row("api-link")).toMatchObject({
    endpoint: "/v1/chat/completions", costs: { reference: { amount: 0.5 }, channel: { amount: 0.5 } },
  });
  expect(row("subscription-link").costs).toMatchObject({ reference: { amount: 0.5 }, channel: null });
  expect(row("missing-tokens").costs).toMatchObject({ reference: null, channel: null });
});

it("keeps recorded local rates when an event grows and only prices dated imports with evidence", async () => {
  await syncRates(1);
  const { ingestAgentUsageEvents } = await import("@/lib/db/repos/agentUsageRepo.js");
  const local = { dedupeKey: "growing-event", tool: "test-tool", model, timestamp, inputTokens: 100_000, outputTokens: 0 };
  const row = (key: string) => JSON.parse(
    adapter.get("SELECT costSnapshot FROM agent_usage_events WHERE dedupeKey = ?", [key]).costSnapshot,
  );

  await ingestAgentUsageEvents([local]);
  expect(row(local.dedupeKey)).toMatchObject({ reference: { amount: 0.1 }, channel: null });
  await syncRates(3);
  const grown = { ...local, inputTokens: 200_000 };
  await ingestAgentUsageEvents([grown]);
  expect(row(local.dedupeKey)).toMatchObject({ reference: { amount: 0.2, rate: { rates: { input: 1 } } } });
  expect(await ingestAgentUsageEvents([grown])).toEqual({ accepted: 0, deduped: 1 });

  await ingestAgentUsageEvents([{ ...local, dedupeKey: "unpriced-import", timestamp: "2018-01-02T00:00:00.000Z" }]);
  expect(row("unpriced-import")).toMatchObject({ reference: null, channel: null });
});

it("prices current local events consistently across UTC midnight without pricing older imports from today's catalog", async () => {
  vi.setSystemTime(new Date("2026-12-06T12:00:00Z"));
  try {
    await syncRates(1);
    vi.setSystemTime(new Date("2026-12-07T01:00:00Z"));
    const now = new Date().toISOString();
    const { saveRequestUsage } = await import("@/lib/db/repos/usageRepo.js");
    const { ingestAgentUsageEvents } = await import("@/lib/db/repos/agentUsageRepo.js");
    await saveRequestUsage({ provider: "openai", model, timestamp: now, requestDetailId: "new-day",
      tokens: { prompt_tokens: 100_000, completion_tokens: 0 } });
    await ingestAgentUsageEvents([{ dedupeKey: "new-day-local", tool: "test-tool", model, timestamp: now,
      inputTokens: 100_000, outputTokens: 0 }]);
    const gateway = JSON.parse(adapter.get("SELECT costSnapshot FROM usageHistory WHERE requestDetailId = 'new-day'").costSnapshot);
    const local = JSON.parse(adapter.get("SELECT costSnapshot FROM agent_usage_events WHERE dedupeKey = 'new-day-local'").costSnapshot);
    expect(gateway.reference.amount).toBe(0.1);
    expect(local.reference).toEqual(gateway.reference);
    expect(local.channel).toBeNull();
    const fetchPricing = vi.fn(async () => Response.json({ openai: { models: { [model]: { cost: { input: 2, output: 2 } } } } }));
    vi.stubGlobal("fetch", fetchPricing);
    try {
      database.checkAndAutoSyncPricing();
      await vi.waitFor(() => expect(fetchPricing).toHaveBeenCalledTimes(1));
      await vi.waitFor(async () => expect((await database.getModelsDevPricingMeta()).lastUpdated).toBe(now));
    } finally {
      vi.unstubAllGlobals();
    }
  } finally {
    vi.useRealTimers();
  }
});

it("withholds channel estimates for apikey subscription providers and resolves suffixed or offset-timed models", async () => {
  vi.setSystemTime(new Date("2026-12-07T17:00:00Z"));
  const feed = {
    openai: { models: { [model]: { cost: { input: 1, output: 2 } } } },
    anthropic: { models: { "claude-sonnet-5-5": { canonical_model_id: "anthropic/claude-sonnet-5-5", cost: { input: 2, output: 10 } } } },
    minimax: { models: { "MiniMax-M3": { canonical_model_id: "minimax/minimax-m3", cost: { input: 0.3, output: 1.2 } } } },
  };
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(feed)));
  try {
    expect((await database.syncModelsDevPricing(true)).success).toBe(true);
    const { saveRequestUsage } = await import("@/lib/db/repos/usageRepo.js");
    const pricingRepo = await import("@/lib/db/repos/pricingRepo.js");

    const minimaxConn = await database.createProviderConnection({ provider: "minimax", authType: "apikey", apiKey: "mm-key" });
    await saveRequestUsage({
      provider: "minimax",
      model: "MiniMax-M3",
      connectionId: minimaxConn.id,
      endpoint: "/v1/messages",
      requestDetailId: "minimax-sub",
      timestamp: "2026-12-08T01:00:00+08:00",
      tokens: { prompt_tokens: 1_000_000, completion_tokens: 0 },
    });
    const minimaxSnapshot = JSON.parse(
      adapter.get("SELECT costSnapshot FROM usageHistory WHERE requestDetailId = 'minimax-sub'").costSnapshot,
    );
    expect(minimaxSnapshot).toMatchObject({ reference: { amount: 0.3 }, channel: null });

    await saveRequestUsage({
      provider: "claude",
      model: "claude-sonnet-5-5(high)",
      requestDetailId: "claude-suffixed",
      timestamp: "2026-12-08T01:00:00+08:00",
      tokens: { prompt_tokens: 500_000, completion_tokens: 0 },
    });
    const claudeSnapshot = JSON.parse(
      adapter.get("SELECT costSnapshot FROM usageHistory WHERE requestDetailId = 'claude-suffixed'").costSnapshot,
    );
    expect(claudeSnapshot).toMatchObject({ reference: { amount: 1 }, channel: null });

    const catalog = await pricingRepo.getUsagePricingCatalog(["2026-12-07T17:00:00Z"]);
    const agResolved = pricingRepo.resolveUsageRates(catalog, {
      provider: "antigravity",
      model: "claude-sonnet-5-5",
      timestamp: "2026-12-07T17:00:00Z",
    });
    expect(agResolved.reference?.model).toBe("anthropic/claude-sonnet-5-5");
    expect(agResolved.channel).toBeNull();
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
