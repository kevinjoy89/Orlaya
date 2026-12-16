// getTraySummary contract: tray tokens must equal prompt + completion.
// prompt_tokens is cache-inclusive, so cached tokens must not be added again.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

interface TrayBucket {
  tokens: number;
  requests: number;
  prompt: number;
  completion: number;
  cached: number;
}

type TraySummary = Record<"day" | "week" | "month" | "year" | "all", TrayBucket>;

interface UsageDb {
  initDb: () => Promise<void>;
  saveRequestUsage: (entry: Record<string, unknown>) => Promise<void>;
  getTraySummary: () => Promise<TraySummary>;
}

const PERIODS: readonly (keyof TraySummary)[] = [
  "day",
  "week",
  "month",
  "year",
  "all",
];

const originalDataDir = process.env.DATA_DIR;
let tempDir: string | undefined;
let db: UsageDb;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-usage-tray-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = (await import("@/lib/db/index.js")) as unknown as UsageDb;
  await db.initDb();
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("usage tray summary", () => {
  it("counts tokens as prompt + completion without adding cached twice", async () => {
    await db.saveRequestUsage({
      provider: "tray-test",
      model: "tray-model",
      timestamp: new Date().toISOString(),
      tokens: {
        prompt_tokens: 100,
        completion_tokens: 50,
        cached_tokens: 20,
      },
      status: "ok",
    });

    const summary = await db.getTraySummary();
    for (const period of PERIODS) {
      expect(summary[period].prompt, period + " prompt").toBe(100);
      expect(summary[period].completion, period + " completion").toBe(50);
      expect(summary[period].cached, period + " cached").toBe(20);
      // prompt already includes cached: 100 + 50 = 150, not 170
      expect(summary[period].tokens, period + " tokens").toBe(150);
    }
  });
});
