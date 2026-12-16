// Tray metric endpoint contract.
//
// The macOS menu bar needs three numbers the existing tray summary does not
// carry: the reference cost in the display currency and the lowest remaining
// quota across the watch scope. Both are computed here so the Rust side only
// formats a display value, and both must stay sanitized: no account names, no
// credentials, no provider diagnostics.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/db/repos/usageExchangeRates.js", () => ({ getUsageExchangeRates: vi.fn() }));

const originalDataDir = process.env.DATA_DIR;
const FIXED_NOW = new Date(2026, 11, 17, 12, 0, 0);
let dataDir: string;
let adapter: Awaited<ReturnType<typeof import("@/lib/db/driver.js").getAdapter>>;
let metric: typeof import("@/server/quickPanel/trayMetric.js");
let settings: typeof import("@/lib/db/repos/settingsRepo.js");
let exchange: typeof import("@/lib/db/repos/usageExchangeRates.js");

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FIXED_NOW);
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-tray-metric-"));
  process.env.DATA_DIR = dataDir;
  adapter = await import("@/lib/db/driver.js").then((m) => m.getAdapter());
  metric = await import("@/server/quickPanel/trayMetric.js");
  settings = await import("@/lib/db/repos/settingsRepo.js");
  exchange = await import("@/lib/db/repos/usageExchangeRates.js");
});

afterAll(() => {
  vi.useRealTimers();
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

beforeEach(async () => {
  vi.setSystemTime(FIXED_NOW);
  adapter.run("DELETE FROM usageHistory");
  adapter.run("DELETE FROM usageDaily");
  adapter.run("DELETE FROM providerConnections");
  (exchange.getUsageExchangeRates as any).mockReset();
  (exchange.getUsageExchangeRates as any).mockResolvedValue(new Map());
  await settings.updateSettings({
    usageCostCurrency: "USD",
    usagePeriodMode: "calendar",
    quotaWatchlist: [],
  });
});

function usageRow(options: { reference?: number | null; currency?: string; provider?: string }) {
  const at = new Date(2026, 11, 17, 10, 0, 0);
  const snapshot = JSON.stringify({
    reference: options.reference == null
      ? null
      : { amount: options.reference, rate: { currency: options.currency ?? "USD", model: "openai/gpt-5", source: "fixture" } },
  });
  adapter.run(
    `INSERT INTO usageHistory(timestamp, provider, model, promptTokens, completionTokens, tokens, cost, costSnapshot)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?)`,
    [at.toISOString(), options.provider ?? "openai", "gpt-5", 100, 50, JSON.stringify({ prompt_tokens: 100, completion_tokens: 50 }), snapshot],
  );
}

it("cost uses the reference amount in the display currency", async () => {
  usageRow({ reference: 1.5 });
  usageRow({ reference: 0.25 });
  const result = await metric.buildTrayMetric({ metric: "cost", period: "day", source: "gateway" });
  expect(result).toEqual({ status: "known", metric: "cost", amount: 1.75, currency: "USD" });
});

it("cost stays unknown when no record has a price", async () => {
  usageRow({ reference: null });
  const result = await metric.buildTrayMetric({ metric: "cost", period: "day", source: "gateway" });
  expect(result.status).toBe("unknown");
  expect(result.amount).toBeUndefined();
  expect(result.percent).toBeUndefined();
});

it("cost follows the display currency, not the recorded one", async () => {
  usageRow({ reference: 1, currency: "USD" });
  (exchange.getUsageExchangeRates as any).mockResolvedValue(new Map([["2026-12-17", { cnyPerUsd: 7.2 }]]));
  await settings.updateSettings({ usageCostCurrency: "CNY" });
  const result = await metric.buildTrayMetric({ metric: "cost", period: "day", source: "gateway" });
  expect(result).toMatchObject({ status: "known", currency: "CNY", amount: 7.2 });
});

it("requests and tokens mirror the tray summary buckets", async () => {
  usageRow({ reference: 1 });
  usageRow({ reference: 1 });
  const tokens = await metric.buildTrayMetric({ metric: "tokens", period: "day", source: "gateway" });
  expect(tokens).toMatchObject({ status: "known", tokens: 300 });
  const requests = await metric.buildTrayMetric({ metric: "requests", period: "day", source: "gateway" });
  expect(requests).toMatchObject({ status: "known", requests: 2 });
});

it("an icon metric reports no value at all", async () => {
  usageRow({ reference: 1 });
  const result = await metric.buildTrayMetric({ metric: "icon", period: "day", source: "gateway" });
  expect(result).toEqual({ status: "unknown", metric: "icon" });
});

it("lowest quota uses the watch scope and reports unknown without a comparable project", async () => {
  // No watch snapshot: the scope is empty, so the percentage is unknown rather
  // than a depleted zero
  const empty = await metric.buildTrayMetric({ metric: "lowestQuota", period: "day", source: "gateway" });
  expect(empty).toEqual({ status: "unknown", metric: "lowestQuota" });
});

it("lowest quota takes the tightest known window inside the watch scope", async () => {
  const snapshot = [
    { id: "a", enabled: true, quotaCapable: true, source: "provider", worstPercent: 42, level: "normal" },
    { id: "b", enabled: true, quotaCapable: true, source: "provider", worstPercent: 8, level: "tight" },
    { id: "c", enabled: false, quotaCapable: true, source: "provider", worstPercent: 1, level: "depleted" },
    { id: "d", enabled: true, quotaCapable: true, source: "local", worstPercent: null, level: "unknown" },
  ];
  await metric.writeWatchScope(snapshot);
  const result = await metric.buildTrayMetric({ metric: "lowestQuota", period: "day", source: "gateway" });
  expect(result).toEqual({ status: "known", metric: "lowestQuota", percent: 8 });
});

it("stars narrow the watch scope and an all-unknown star set stays unknown", async () => {
  const snapshot = [
    { id: "a", enabled: true, quotaCapable: true, source: "provider", worstPercent: 42, level: "normal" },
    { id: "b", enabled: true, quotaCapable: true, source: "provider", worstPercent: 8, level: "tight" },
  ];
  await metric.writeWatchScope(snapshot);
  await settings.updateSettings({ quotaWatchlist: ["a"] });
  expect(await metric.buildTrayMetric({ metric: "lowestQuota", period: "day", source: "gateway" }))
    .toEqual({ status: "known", metric: "lowestQuota", percent: 42 });
  // A star pointing at a project the snapshot does not know must not widen the
  // scope back to every project
  await settings.updateSettings({ quotaWatchlist: ["missing"] });
  expect((await metric.buildTrayMetric({ metric: "lowestQuota", period: "day", source: "gateway" })).status)
    .toBe("unknown");
});

it("the published watch scope never carries account identity", async () => {
  const stored = await metric.writeWatchScope([
    {
      id: "a", enabled: true, quotaCapable: true, source: "provider", worstPercent: 42, level: "normal",
      providerLabel: "Anthropic", accountLabel: "someone@example.com",
    },
  ]);
  expect(stored).toBe(1);
  const raw = adapter.get(`SELECT value FROM _meta WHERE key = ?`, [metric.WATCH_SCOPE_META_KEY]).value;
  expect(raw).not.toContain("someone@example.com");
  expect(raw).not.toContain("Anthropic");
  expect(raw).toContain("worstPercent");
  const result = await metric.buildTrayMetric({ metric: "lowestQuota", period: "day", source: "gateway" });
  expect(JSON.stringify(result)).not.toContain("example.com");
});

it("the published scope is capped and drops unusable entries", async () => {
  const entries = Array.from({ length: metric.WATCH_SCOPE_MAX_ENTRIES + 50 }, (_, index) => ({
    id: `p${index}`, enabled: true, quotaCapable: true, source: "provider", worstPercent: index,
  }));
  entries.push({ id: "bad", enabled: "yes", quotaCapable: true, source: "provider", worstPercent: 1 });
  entries.push({ id: "", enabled: true, quotaCapable: true, source: "provider", worstPercent: 1 });
  const stored = await metric.writeWatchScope(entries);
  expect(stored).toBe(metric.WATCH_SCOPE_MAX_ENTRIES);
  expect((await metric.readWatchScope()).length).toBe(metric.WATCH_SCOPE_MAX_ENTRIES);
});

it("rejects an unknown metric, period or source", async () => {
  await expect(metric.buildTrayMetric({ metric: "bogus", period: "day", source: "gateway" }))
    .rejects.toThrow(/metric/i);
  await expect(metric.buildTrayMetric({ metric: "tokens", period: "hour", source: "gateway" }))
    .rejects.toThrow(/period/i);
  await expect(metric.buildTrayMetric({ metric: "tokens", period: "day", source: "cloud" }))
    .rejects.toThrow(/source/i);
});
