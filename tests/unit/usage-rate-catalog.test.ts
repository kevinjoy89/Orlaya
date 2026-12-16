import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { parseUsagePricingSnapshot, resolveUsageRates } from "../../engine/providers/pricing.js";

const date = "2026-12-07";
const timestamp = `${date}T12:00:00Z`;
const claude = "anthropic/claude-sonnet-5-5";
const standard = { input: 2, output: 10, cache_read: 0 };

describe("usage pricing catalog", () => {
  const snapshot = parseUsagePricingSnapshot({
    anthropic: { models: { "claude-sonnet-5-5": { canonical_model_id: claude, cost: standard } } },
    openrouter: {
      models: {
        "sonnet-5.5-special": { canonical_model_id: claude, cost: { input: 1, output: 6 } },
        "claude-sonnet-5-5": { cost: { input: 3, output: 8 } },
        "non-lab-model": { canonical_model_id: "unknown/non-lab-model", cost: { input: 1, output: 2 } },
      },
    },
    google: { models: { "gemini-3.1-pro-preview": { cost: {
      input: 2, output: 12, cache_read: 0.2,
      context_over_200k: { input: 4, output: 18 },
      tiers: [{ input: 5, output: 20, cache_read: 0.5, tier: { type: "context", size: 272_000 } }],
    } } } },
  }, date);
  const catalog = { latest: snapshot, byDate: { [date]: snapshot } };

  it("uses a reseller's verified canonical ID for the first-party reference and exact reseller rate for channel", () => {
    const result = resolveUsageRates(catalog, { provider: "openrouter", model: "sonnet-5.5-special", timestamp });
    expect(result.reference).toMatchObject({ model: claude, source: "models.dev:anthropic", rates: { input: 2, cached: 0 } });
    expect(result.channel).toMatchObject({ model: "sonnet-5.5-special", source: "models.dev:openrouter", rates: { input: 1 } });
    expect(resolveUsageRates(catalog, { model: "claude-sonnet-5-5", timestamp })).toEqual({ reference: result.reference, channel: null });
    expect(resolveUsageRates(catalog, { provider: "openrouter", model: "sonnet-5.5-special", timestamp, allowChannel: false }))
      .toEqual({ reference: result.reference, channel: null });
  });

  it("requires evidence for the canonical match and channel price", () => {
    const ambiguous = resolveUsageRates(catalog, { provider: "openrouter", model: "claude-sonnet-5-5", timestamp });
    expect(ambiguous.reference).toBeNull();
    expect(ambiguous.channel?.rates.input).toBe(3);
    const unknownLab = resolveUsageRates(catalog, { provider: "openrouter", model: "non-lab-model", timestamp });
    expect(unknownLab.reference).toBeNull();
    const unknownChannel = resolveUsageRates(catalog, { provider: "new-reseller", model: claude, timestamp });
    expect(unknownChannel.reference?.model).toBe(claude);
    expect(unknownChannel.channel).toBeNull();
  });

  it("preserves explicit input boundaries and keeps the channel currency and free plans", () => {
    const long = resolveUsageRates(catalog, { provider: "gemini", model: "gemini-3.1-pro-preview", timestamp });
    expect(long.reference?.tiers).toEqual([{ aboveInputTokens: 272_000, rates: { input: 5, output: 20, cached: 0.5 } }]);
    expect(long.channel?.tiers).toEqual(long.reference?.tiers);
    const fun = resolveUsageRates(catalog, { provider: "funtoken-api", model: "GLM-flash-discount", timestamp, live: true });
    expect(fun.channel).toMatchObject({ currency: "CNY", rates: { input: 0.16, cache_creation: 0 } });
    expect(resolveUsageRates(catalog, { provider: "funtoken-api", model: "GLM-flash-discount", timestamp }).channel).toBeNull();
    expect(resolveUsageRates(catalog, { provider: "cline", model: "cline-free/claude-sonnet-5-5", timestamp }).channel?.rates.input).toBe(0);
    expect(resolveUsageRates(catalog, { provider: "unrelated", model: "cline-free/claude-sonnet-5-5", timestamp }).channel).toBeNull();
    expect(resolveUsageRates(catalog, { provider: "openrouter", model: "deepseek/deepseek-v4.1-flash:free", timestamp }).channel?.rates.output).toBe(0);
  });
});

it("persists dated snapshots for late events and reads them without fetching per request", async () => {
  const dataDir = mkdtempSync(join(tmpdir(), "orlaya-usage-catalog-"));
  vi.stubEnv("DATA_DIR", dataDir);
  const prices = (input: number) => ({
    anthropic: { models: { "claude-sonnet-5-5": { canonical_model_id: claude, cost: { ...standard, input } } } },
  });
  const fetchMock = vi.fn()
    .mockResolvedValueOnce(Response.json(prices(3)))
    .mockResolvedValueOnce(Response.json(prices(4)));
  vi.stubGlobal("fetch", fetchMock);
  try {
    const repo = await import("@/lib/db/repos/pricingRepo.js");
    const { getAdapter } = await import("@/lib/db/driver.js");
    const first = "2026-12-05T12:00:00Z";
    const missing = "2026-12-06T12:00:00Z";
    const db = await getAdapter();
    const oldChannel = { amount: 0.4, rate: { rates: { input: 1, output: 4 }, currency: "USD", source: "stored", model: claude } };
    const savedReference = { reference: oldChannel, channel: null };
    for (const [model, eventTime, snapshot, tokens] of [
      [claude, first, null, { prompt_tokens: 100, completion_tokens: 50 }],
      [claude, first, { reference: null, channel: oldChannel }, { prompt_tokens: 100, completion_tokens: 50 }],
      [claude, first, savedReference, { prompt_tokens: 100, completion_tokens: 50 }],
      [claude, missing, null, { prompt_tokens: 100, completion_tokens: 50 }],
      [claude, first, null, {}],
      ["unknown-model", first, null, { prompt_tokens: 100, completion_tokens: 50 }],
    ]) {
      db.run("INSERT INTO usageHistory(model, timestamp, cost, costSnapshot, tokens) VALUES (?, ?, 5, ?, ?)",
        [model, eventTime, snapshot && JSON.stringify(snapshot), JSON.stringify(tokens)]);
    }
    db.run(`INSERT INTO agent_usage_events
      (dedupeKey, tool, model, timestamp, dateKey, inputTokens, cacheReadTokens, outputTokens, cost, createdAt)
      VALUES ('local', 'claude-code', ?, ?, '2026-12-05', 80, 20, 50, 6, ?)`, [claude, first, first]);
    vi.setSystemTime(new Date(first));
    expect(await repo.syncModelsDevPricing()).toMatchObject({ success: true });
    await vi.waitFor(() => {
      const rows = db.all("SELECT cost, costSnapshot FROM usageHistory ORDER BY id");
      const local = db.get("SELECT cost, costSnapshot FROM agent_usage_events WHERE dedupeKey = 'local'");
      expect(rows[0].costSnapshot).not.toBeNull();
      expect(rows[0].cost).toBe(5);
      expect(JSON.parse(rows[0].costSnapshot)).toMatchObject({ reference: { amount: 0.0008 }, channel: null, legacy: true });
      const newRow = JSON.parse(rows[1].costSnapshot);
      expect(newRow).toMatchObject({ reference: { amount: 0.0008 }, channel: oldChannel });
      expect(newRow.legacy).toBeUndefined();
      expect(JSON.parse(rows[2].costSnapshot)).toEqual(savedReference);
      expect(rows.slice(3).map((row) => row.costSnapshot)).toEqual([null, null, null]);
      expect(local.cost).toBe(6);
      expect(JSON.parse(local.costSnapshot)).toMatchObject({ reference: { amount: 0.00074 }, channel: null, legacy: true });
    });
    vi.setSystemTime(new Date(timestamp));
    expect(await repo.syncModelsDevPricing()).toMatchObject({ success: true });
    const catalog = await repo.getUsagePricingCatalog([timestamp, first, missing]);
    expect(repo.resolveUsageRates(catalog, { provider: "cc", model: claude, timestamp: first }).reference?.rates.input).toBe(3);
    expect(repo.resolveUsageRates(catalog, { model: claude, timestamp }).reference?.rates.input).toBe(4);
    expect(repo.resolveUsageRates(catalog, { model: claude, timestamp: missing }).reference).toBeNull();
    expect(repo.resolveUsageRates(catalog, { model: claude, timestamp: "2026-12-08T12:00:00Z", live: true }).reference?.rates.input).toBe(4);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
