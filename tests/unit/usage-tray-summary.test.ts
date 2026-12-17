// getTraySummary contract: tray tokens must equal prompt + completion.
// prompt_tokens is cache-inclusive, so cached tokens must not be added again.
// The summary also reports failed requests and must agree with the main-window
// usage stats under the same period windows.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

interface TrayBucket {
  tokens: number;
  requests: number;
  prompt: number;
  completion: number;
  cached: number;
  errors: number;
}

type TraySummary = Record<"day" | "week" | "month" | "year" | "all", TrayBucket>;

interface UsageStats {
  totalRequests: number;
  errorCount: number;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalCachedTokens: number;
}

interface UsageDb {
  initDb: () => Promise<void>;
  saveRequestUsage: (entry: Record<string, unknown>) => Promise<void>;
  getTraySummary: () => Promise<TraySummary>;
  getUsageStats: (period: string) => Promise<UsageStats>;
}

interface Adapter {
  run: (sql: string, params?: unknown[]) => unknown;
}

interface DriverModule {
  getAdapter: () => Promise<Adapter>;
}

const PERIODS: readonly (keyof TraySummary)[] = [
  "day",
  "week",
  "month",
  "year",
  "all",
];

// Fixed local Thursday so calendar windows are deterministic in every timezone.
const FIXED_NOW = new Date(2026, 11, 17, 12, 0, 0);
const at = (year: number, month: number, day: number, hour: number) =>
  new Date(year, month - 1, day, hour).toISOString();

const originalDataDir = process.env.DATA_DIR;
let tempDir: string | undefined;
let db: UsageDb;
let driver: DriverModule;

beforeAll(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(FIXED_NOW);
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-usage-tray-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = (await import("@/lib/db/index.js")) as unknown as UsageDb;
  await db.initDb();
  driver = (await import("@/lib/db/driver.js")) as unknown as DriverModule;
});

beforeEach(async () => {
  const adapter = await driver.getAdapter();
  adapter.run("DELETE FROM usageHistory");
  adapter.run("DELETE FROM usageDaily");
  adapter.run("DELETE FROM requestDetails");
});

afterAll(() => {
  vi.useRealTimers();
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

const record = (
  requestDetailId: string,
  timestamp: string,
  tokens: Record<string, number>,
  endpoint: string | null = "/v1/chat/completions",
) =>
  db.saveRequestUsage({
    provider: "tray-test",
    model: "tray-model",
    timestamp,
    endpoint,
    tokens,
    status: "ok",
    requestDetailId,
  });

const recordError = async (id: string, timestamp: string) => {
  const adapter = await driver.getAdapter();
  adapter.run(
    "INSERT INTO requestDetails(id, timestamp, provider, model, connectionId, status, data) VALUES(?, ?, ?, ?, ?, ?, ?)",
    [id, timestamp, "tray-test", "tray-model", null, "error", "{}"],
  );
};

describe("usage tray summary", () => {
  it("counts tokens as prompt + completion without adding cached twice", async () => {
    await record("d1", at(2026, 12, 17, 11), {
      prompt_tokens: 100,
      completion_tokens: 50,
      cached_tokens: 20,
    });

    const summary = await db.getTraySummary();
    for (const period of PERIODS) {
      expect(summary[period].prompt, period + " prompt").toBe(100);
      expect(summary[period].completion, period + " completion").toBe(50);
      expect(summary[period].cached, period + " cached").toBe(20);
      // prompt already includes cached: 100 + 50 = 150, not 170
      expect(summary[period].tokens, period + " tokens").toBe(150);
      expect(summary[period].requests, period + " requests").toBe(1);
      expect(summary[period].errors, period + " errors").toBe(0);
    }
  });

  it("counts failed requests per period and matches main-window stats across day boundaries", async () => {
    // Today: two complete calls plus a retried write for the same call that
    // first arrived without endpoint; the second write must complete the row
    // instead of counting a duplicate call.
    await record("d1", at(2026, 12, 17, 11), {
      prompt_tokens: 100,
      completion_tokens: 50,
      cached_tokens: 20,
    });
    await record("d2", at(2026, 12, 17, 10), {
      prompt_tokens: 100,
      completion_tokens: 50,
      cached_tokens: 20,
    }, null);
    await record("d2", at(2026, 12, 17, 10), {
      prompt_tokens: 100,
      completion_tokens: 50,
      cached_tokens: 20,
    });
    // Yesterday (same week): legacy token field names without a cached metric.
    await record("d3", at(2026, 12, 16, 10), {
      input_tokens: 10,
      output_tokens: 5,
    });
    // Earlier this month.
    await record("d4", at(2026, 12, 1, 9), {
      prompt_tokens: 1,
      completion_tokens: 1,
      cached_tokens: 0,
    });
    // Previous year: only counted by the all-time bucket.
    await record("d5", at(2025, 12, 31, 9), {
      prompt_tokens: 2,
      completion_tokens: 2,
      cached_tokens: 1,
    });

    await recordError("d1", at(2026, 12, 17, 11));
    await recordError("d3", at(2026, 12, 16, 10));
    await recordError("d4", at(2026, 12, 1, 9));
    await recordError("d5", at(2025, 12, 31, 9));
    // A failure far before every bucket except all-time, proving the query
    // uses the same window as the main-window error count.
    await recordError("old", at(2024, 6, 1, 9));

    const summary = await db.getTraySummary();
    expect(summary.day).toEqual({
      tokens: 300,
      requests: 2,
      prompt: 200,
      completion: 100,
      cached: 40,
      errors: 1,
    });
    expect(summary.week).toEqual({
      tokens: 315,
      requests: 3,
      prompt: 210,
      completion: 105,
      cached: 40,
      errors: 2,
    });
    expect(summary.month).toEqual({
      tokens: 317,
      requests: 4,
      prompt: 211,
      completion: 106,
      cached: 40,
      errors: 3,
    });
    expect(summary.year).toEqual(summary.month);
    expect(summary.all).toEqual({
      tokens: 321,
      requests: 5,
      prompt: 213,
      completion: 108,
      cached: 41,
      errors: 5,
    });

    for (const period of PERIODS) {
      const stats = await db.getUsageStats(period);
      const bucket = summary[period];
      expect(bucket.tokens, period + " tokens").toBe(
        stats.totalPromptTokens + stats.totalCompletionTokens,
      );
      expect(bucket.prompt, period + " prompt").toBe(stats.totalPromptTokens);
      expect(bucket.completion, period + " completion").toBe(stats.totalCompletionTokens);
      expect(bucket.cached, period + " cached").toBe(stats.totalCachedTokens);
      expect(bucket.requests, period + " requests").toBe(stats.totalRequests);
      expect(bucket.errors, period + " errors").toBe(stats.errorCount);
    }
  });

  it("returns zeroed buckets including errors on an empty database", async () => {
    const summary = await db.getTraySummary();
    for (const period of PERIODS) {
      expect(summary[period]).toEqual({
        tokens: 0,
        requests: 0,
        prompt: 0,
        completion: 0,
        cached: 0,
        errors: 0,
      });
    }
  });
});
