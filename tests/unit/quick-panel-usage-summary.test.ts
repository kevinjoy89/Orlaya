// Quick panel usage aggregate contract: fixed local hour buckets for the day
// period, local day buckets otherwise, zero filled gaps and future slots, and a
// reference cost that stays null when no record in the bucket has a price.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/db/repos/usageExchangeRates.js", () => ({ getUsageExchangeRates: vi.fn() }));

const originalDataDir = process.env.DATA_DIR;
// Fixed local Thursday noon so calendar windows are deterministic.
const FIXED_NOW = new Date(2026, 11, 17, 12, 0, 0);
let dataDir: string;
let adapter: Awaited<ReturnType<typeof import("@/lib/db/driver.js").getAdapter>>;
let usageSummary: typeof import("@/server/quickPanel/usageSummary.js");
let settings: typeof import("@/lib/db/repos/settingsRepo.js");
let exchange: typeof import("@/lib/db/repos/usageExchangeRates.js");

function charge(amount: number, currency = "USD") {
  return { amount, rate: { currency, model: "openai/gpt-5", source: "fixture" } };
}

function gatewayRow(options: {
  hour: number;
  minute?: number;
  model?: string;
  provider?: string;
  prompt?: number;
  completion?: number;
  cached?: number;
  reference?: number | null;
  channel?: number | null;
  day?: string;
}) {
  const [year, month, dayOfMonth] = (options.day ?? "2026-12-17").split("-").map(Number);
  const at = new Date(year, month - 1, dayOfMonth, options.hour, options.minute ?? 0);
  const timestamp = at.toISOString();
  const snapshot = JSON.stringify({
    reference: options.reference == null ? null : charge(options.reference),
    channel: options.channel == null ? null : charge(options.channel),
  });
  adapter.run(
    `INSERT INTO usageHistory(timestamp, provider, model, promptTokens, completionTokens, tokens, cost, costSnapshot)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
    [
      timestamp,
      options.provider ?? "openai",
      options.model ?? "gpt-5",
      options.prompt ?? 0,
      options.completion ?? 0,
      JSON.stringify({ prompt_tokens: options.prompt ?? 0, completion_tokens: options.completion ?? 0, cached_tokens: options.cached ?? 0 }),
      snapshot,
    ],
  );
  return timestamp;
}

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FIXED_NOW);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-qp-usage-"));
  process.env.DATA_DIR = dataDir;
  vi.resetModules();
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  usageSummary = await import("@/server/quickPanel/usageSummary.js");
  settings = await import("@/lib/db/repos/settingsRepo.js");
  exchange = await import("@/lib/db/repos/usageExchangeRates.js");
});

beforeEach(async () => {
  adapter.run("DELETE FROM usageHistory");
  adapter.run("DELETE FROM usageDaily");
  adapter.run("DELETE FROM agent_usage_events");
  await settings.updateSettings({ usagePeriodMode: "calendar", usageCostCurrency: "USD" });
  vi.mocked(exchange.getUsageExchangeRates).mockResolvedValue(
    new Map([["2026-12-17", { date: "2026-12-17", cnyPerUsd: 7 }]]),
  );
});

afterAll(() => {
  vi.useRealTimers();
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

it("keeps 24 logical local hour labels across daylight-saving transitions", () => {
  const originalTimezone = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    const start = new Date(2026, 2, 8, 0, 0, 0).getTime();
    const keys = usageSummary.usageBucketKeys("day", start, 24);
    expect(keys).toHaveLength(24);
    expect(keys.map((key) => key.slice(-5))).toEqual(
      Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`),
    );
  } finally {
    if (originalTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = originalTimezone;
  }
});

it("builds 24 local hour buckets for the day period and zero fills the gaps", async () => {
  gatewayRow({ hour: 8, prompt: 100, completion: 50, reference: 0.5 });
  gatewayRow({ hour: 8, minute: 30, prompt: 20, completion: 10, reference: 0.25 });
  gatewayRow({ hour: 9, prompt: 40, completion: 10, reference: null });

  const snapshot = await usageSummary.buildQuickPanelUsageSnapshot({ source: "gateway", period: "day" });

  expect(snapshot.bucketKind).toBe("hour");
  expect(snapshot.buckets).toHaveLength(24);
  expect(snapshot.buckets[0].key).toBe("2026-12-17 00:00");
  expect(snapshot.buckets[23].key).toBe("2026-12-17 23:00");
  expect(snapshot.buckets[8]).toMatchObject({ tokens: 180, requests: 2 });
  expect(snapshot.buckets[8].cost).toEqual({ amount: 0.75, currency: "USD" });
  // A bucket whose only record has no price keeps an unknown cost.
  expect(snapshot.buckets[9]).toMatchObject({ tokens: 50, requests: 1 });
  expect(snapshot.buckets[9].cost).toBeNull();
  // Gap buckets and future hours stay zero, never missing.
  expect(snapshot.buckets[5]).toMatchObject({ tokens: 0, requests: 0 });
  expect(snapshot.buckets[5].cost).toBeNull();
  expect(snapshot.buckets[20]).toMatchObject({ tokens: 0, requests: 0 });

  expect(snapshot.totals).toMatchObject({ tokens: 230, input: 160, output: 70, requests: 3 });
  expect(snapshot.totals.cost).toEqual({ amount: 0.75, currency: "USD" });
});

it("aggregates other periods by local day and zero fills missing days", async () => {
  // Week period: Monday 14th through today (Thursday 17th). One record on
  // Monday, four today, and nothing in between.
  gatewayRow({ day: "2026-12-14", hour: 10, prompt: 10, completion: 5, cached: 2 });
  for (let index = 0; index < 4; index += 1) {
    gatewayRow({ hour: 9 + index, prompt: 25, completion: 12, cached: 8 });
  }

  const snapshot = await usageSummary.buildQuickPanelUsageSnapshot({ source: "gateway", period: "week" });

  expect(snapshot.bucketKind).toBe("day");
  // Week starts on Monday: 14, 15, 16, 17 (today) are the current week days.
  expect(snapshot.buckets.map((bucket) => bucket.key)).toEqual([
    "2026-12-14",
    "2026-12-15",
    "2026-12-16",
    "2026-12-17",
  ]);
  // 15 tokens on Monday and 4 x 37 today; the two empty days stay as zero buckets.
  expect(snapshot.buckets.map((bucket) => bucket.tokens)).toEqual([15, 0, 0, 148]);
  expect(snapshot.totals).toMatchObject({ tokens: 163, requests: 5, cached: 34 });
});

it("converts reference costs into the display currency with the usage day rate", async () => {
  gatewayRow({ hour: 8, prompt: 10, completion: 5, reference: 1 });
  gatewayRow({ day: "2026-12-16", hour: 20, prompt: 10, completion: 5, reference: 2 });
  vi.mocked(exchange.getUsageExchangeRates).mockResolvedValue(
    new Map([
      ["2026-12-17", { date: "2026-12-17", cnyPerUsd: 7 }],
      ["2026-12-16", { date: "2026-12-16", cnyPerUsd: 6 }],
    ]),
  );
  await settings.updateSettings({ usageCostCurrency: "CNY" });

  const snapshot = await usageSummary.buildQuickPanelUsageSnapshot({ source: "gateway", period: "week" });

  expect(snapshot.currency).toBe("CNY");
  // Each bucket converts with its own day's rate: 2 USD x 6 and 1 USD x 7.
  const byKey = new Map(snapshot.buckets.map((bucket) => [bucket.key, bucket]));
  expect(byKey.get("2026-12-16")?.cost).toEqual({ amount: 12, currency: "CNY" });
  expect(byKey.get("2026-12-17")?.cost).toEqual({ amount: 7, currency: "CNY" });
  expect(snapshot.totals.cost).toEqual({ amount: 19, currency: "CNY" });
});

it("keeps an unpriced group unknown instead of counting it as free", async () => {
  gatewayRow({ hour: 8, prompt: 10, completion: 5, reference: null });
  gatewayRow({ hour: 9, prompt: 10, completion: 5, reference: 2 });

  const snapshot = await usageSummary.buildQuickPanelUsageSnapshot({ source: "gateway", period: "day" });

  expect(snapshot.buckets[8].cost).toBeNull();
  expect(snapshot.buckets[9].cost).toEqual({ amount: 2, currency: "USD" });
  expect(snapshot.totals.cost).toEqual({ amount: 2, currency: "USD" });
  expect(snapshot.totals.tokens).toBe(30);
});

it("ranks the gateway by model and provider and hides an empty dimension", async () => {
  gatewayRow({ hour: 8, model: "gpt-5", provider: "openai", prompt: 100, completion: 50 });
  gatewayRow({ hour: 9, model: "gpt-5", provider: "openai", prompt: 100, completion: 50 });
  gatewayRow({ hour: 10, model: "claude", provider: "anthropic", prompt: 40, completion: 10 });

  const snapshot = await usageSummary.buildQuickPanelUsageSnapshot({ source: "gateway", period: "day" });

  expect(snapshot.rankings.model.map((row) => [row.key, row.tokens, row.requests])).toEqual([
    ["gpt-5", 300, 2],
    ["claude", 50, 1],
  ]);
  expect(snapshot.rankings.provider.map((row) => row.key)).toEqual(["openai", "anthropic"]);
  expect(snapshot.rankings.tool).toEqual([]);
  expect(snapshot.dimensions).toEqual(["model", "provider"]);
});

it("ranks local sessions by model and tool with the tool display name", async () => {
  const event = (dedupe: string, tool: string, model: string, input: number, output: number, read: number) =>
    adapter.run(
      `INSERT INTO agent_usage_events(dedupeKey, tool, model, timestamp, dateKey, inputTokens,
         outputTokens, cacheCreationTokens, cacheReadTokens, thinkingTokens, cost, costSnapshot, createdAt)
       VALUES (?, ?, ?, ?, '2026-12-17', ?, ?, 0, ?, 0, 0, NULL, ?)`,
      [dedupe, tool, model, new Date(2026, 11, 17, 9).toISOString(), input, output, read, new Date().toISOString()],
    );
  event("a", "claude", "claude-sonnet", 100, 50, 20);
  event("b", "codex", "gpt-5", 10, 5, 0);

  const snapshot = await usageSummary.buildQuickPanelUsageSnapshot({ source: "local", period: "day" });

  expect(snapshot.rankings.model.map((row) => row.key)).toEqual(["claude-sonnet", "gpt-5"]);
  expect(snapshot.rankings.tool.map((row) => row.label)).toEqual(["Claude Code", "Codex"]);
  expect(snapshot.rankings.provider).toEqual([]);
  expect(snapshot.dimensions).toEqual(["model", "tool"]);
  // Local input already includes cache reads once; tokens stay input + output.
  expect(snapshot.totals).toMatchObject({ tokens: 185, input: 130, output: 55, cached: 20, requests: 2 });
});

it("returns zero-filled buckets and empty dimensions for a source without records", async () => {
  const snapshot = await usageSummary.buildQuickPanelUsageSnapshot({ source: "local", period: "day" });

  expect(snapshot.buckets).toHaveLength(24);
  expect(snapshot.buckets.every((bucket) => bucket.tokens === 0 && bucket.cost === null)).toBe(true);
  expect(snapshot.totals).toMatchObject({ tokens: 0, requests: 0 });
  expect(snapshot.totals.cost).toBeNull();
  expect(snapshot.dimensions).toEqual([]);
});

it("rejects an unknown source or period", () => {
  expect(usageSummary.parseUsageQuery(new URLSearchParams("source=both"))).toMatchObject({
    ok: false,
    error: "Invalid usage source",
  });
  expect(usageSummary.parseUsageQuery(new URLSearchParams("period=quarter"))).toMatchObject({
    ok: false,
    error: "Invalid usage period",
  });
  expect(usageSummary.parseUsageQuery(new URLSearchParams("source=local&period=month"))).toMatchObject({
    ok: true,
    query: { source: "local", period: "month" },
  });
  expect(usageSummary.parseUsageQuery(new URLSearchParams(""))).toMatchObject({
    ok: true,
    query: { source: "gateway", period: "day" },
  });
});

it("serves the sanitized snapshot over the quick panel endpoint and rejects bad queries", async () => {
  gatewayRow({ hour: 8, model: "gpt-5", provider: "openai", prompt: 100, completion: 50, reference: 1 });
  const route = await import("@/server/routes/api/quick-panel/usage/summary/route");

  const ok = await route.GET(new Request("http://localhost/api/quick-panel/usage/summary?source=gateway&period=day"));
  expect(ok.status).toBe(200);
  expect(ok.headers.get("cache-control")).toBe("no-store");
  const body = await ok.json();
  expect(body).toMatchObject({
    source: "gateway",
    period: "day",
    currency: "USD",
    bucketKind: "hour",
    totals: { tokens: 150, requests: 1 },
  });
  expect(body.buckets).toHaveLength(24);
  expect(body.rankings.model[0]).toMatchObject({ key: "gpt-5", label: "gpt-5" });

  const invalid = await route.GET(new Request("http://localhost/api/quick-panel/usage/summary?source=both"));
  expect(invalid.status).toBe(400);
  expect(await invalid.json()).toEqual({ error: "Invalid usage source" });
});

it("never leaks credentials, prompts or account identity through the usage endpoint", async () => {
  adapter.run("DELETE FROM usageHistory");
  adapter.run("DELETE FROM agent_usage_events");
  adapter.run(
    `INSERT INTO usageHistory(timestamp, provider, model, apiKey, endpoint, promptTokens, completionTokens, tokens, costSnapshot)
     VALUES (?, 'openai', 'gpt-5', 'sk-secret-should-not-leak', '/v1/chat/completions', 10, 5, '{}', ?)`,
    [new Date(2026, 11, 17, 8).toISOString(), JSON.stringify({ reference: { amount: 1, rate: { currency: "USD", model: "openai/gpt-5" } } })],
  );
  adapter.run(
    `INSERT INTO agent_usage_events(dedupeKey, tool, model, timestamp, dateKey, inputTokens, outputTokens,
       cacheCreationTokens, cacheReadTokens, thinkingTokens, cost, costSnapshot, sessionId, projectPath, createdAt)
     VALUES ('leak', 'claude', 'claude-sonnet', ?, '2026-12-17', 10, 5, 0, 0, 0, 0, NULL, 'session-secret', '/Users/me/secret-project', ?)`,
    [new Date(2026, 11, 17, 8).toISOString(), new Date().toISOString()],
  );
  const route = await import("@/server/routes/api/quick-panel/usage/summary/route");

  for (const source of ["gateway", "local"] as const) {
    const response = await route.GET(new Request(`http://localhost/api/quick-panel/usage/summary?source=${source}&period=all`));
    const text = JSON.stringify(await response.json());
    for (const secret of ["sk-secret-should-not-leak", "session-secret", "secret-project", "prompt_tokens"]) {
      expect(text, `${source}: ${secret}`).not.toContain(secret);
    }
  }
});

it("agrees with the main-window usage stats under the same simulated records", async () => {
  // Simulated dataset: two providers, three models, a failed request and one
  // unpriced record. The quick panel aggregate must match the existing
  // main-window stats for the same period.
  gatewayRow({ hour: 7, model: "gpt-5", provider: "openai", prompt: 100, completion: 40, reference: 1 });
  gatewayRow({ hour: 8, model: "gpt-5", provider: "openai", prompt: 60, completion: 20, reference: 0.5 });
  gatewayRow({ hour: 9, model: "claude", provider: "anthropic", prompt: 30, completion: 10, reference: null });
  gatewayRow({ hour: 10, model: "gpt-5-mini", provider: "openai", prompt: 10, completion: 5, reference: 0.25 });
  adapter.run(
    "INSERT INTO requestDetails(id, timestamp, provider, model, status, data) VALUES ('failed', ?, 'openai', 'gpt-5', 'error', '{}')",
    [new Date(2026, 11, 17, 11).toISOString()],
  );

  const snapshot = await usageSummary.buildQuickPanelUsageSnapshot({ source: "gateway", period: "day" });
  const stats = await (await import("@/lib/db/index.js")).getUsageStats("day");

  expect(snapshot.totals.input).toBe(stats.totalPromptTokens);
  expect(snapshot.totals.output).toBe(stats.totalCompletionTokens);
  expect(snapshot.totals.tokens).toBe(stats.totalPromptTokens + stats.totalCompletionTokens);
  expect(snapshot.totals.requests).toBe(stats.totalRequests);
  // Rankings cover the same models as the main-window byModel buckets.
  expect(snapshot.rankings.model.map((row) => row.key).sort()).toEqual(
    Object.values(stats.byModel as Record<string, { rawModel: string }>)
      .map((row) => row.rawModel)
      .sort(),
  );
  // A failed request is not counted as a token record but stays visible there.
  expect(stats.errorCount).toBe(1);
});

it("agrees with the local agent summary under the same simulated records", async () => {
  const insert = (dedupe: string, tool: string, model: string, input: number, output: number, read: number) =>
    adapter.run(
      `INSERT INTO agent_usage_events(dedupeKey, tool, model, timestamp, dateKey, inputTokens,
         outputTokens, cacheCreationTokens, cacheReadTokens, thinkingTokens, cost, costSnapshot, createdAt)
       VALUES (?, ?, ?, ?, '2026-12-17', ?, ?, 0, ?, 0, 0, NULL, ?)`,
      [dedupe, tool, model, new Date(2026, 11, 17, 9).toISOString(), input, output, read, new Date().toISOString()],
    );
  insert("l1", "claude", "claude-sonnet", 100, 40, 30);
  insert("l2", "codex", "gpt-5", 20, 10, 0);

  const snapshot = await usageSummary.buildQuickPanelUsageSnapshot({ source: "local", period: "day" });
  const summary = await (await import("@/lib/db/index.js")).getAgentUsageSummary({
    startDate: new Date(2026, 11, 17, 0, 0, 0).toISOString(),
  });

  expect(snapshot.totals.input).toBe(summary.total.prompt);
  expect(snapshot.totals.output).toBe(summary.total.completion);
  expect(snapshot.totals.tokens).toBe(summary.total.prompt + summary.total.completion);
  expect(snapshot.totals.requests).toBe(summary.total.requests);
  expect(snapshot.totals.cached).toBe(summary.total.cacheRead);
});
