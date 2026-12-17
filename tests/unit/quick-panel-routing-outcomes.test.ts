import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir: string;
let db: any;
let recordRoutingOutcome: (outcome: "success" | "error", at?: Date | number | string) => Promise<void>;
let getRoutingOutcomeSummary: (period?: string, now?: number) => Promise<any>;
let statsEmitter: any;

const MIDDAY = new Date(2026, 11, 17, 12, 0, 0).getTime();
const DAY_START = new Date(2026, 11, 17, 0, 0, 0).getTime();

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-routing-outcomes-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  recordRoutingOutcome = db.recordRoutingOutcome;
  getRoutingOutcomeSummary = db.getRoutingOutcomeSummary;
  statsEmitter = db.statsEmitter;
});

afterAll(() => {
  try {
    (global as any)._dbAdapter?.instance?.close?.();
  } catch {
    // closing a test adapter is best-effort
  }
  delete (global as any)._dbAdapter;
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("quick panel routing outcome statistics", () => {
  it("reports zero traffic with an unknown success rate instead of 0%", async () => {
    const summary = await getRoutingOutcomeSummary("day", MIDDAY);
    expect(summary).toMatchObject({
      period: "day",
      mode: "calendar",
      successCount: 0,
      failureCount: 0,
      totalCount: 0,
      successRate: null,
    });
    expect(summary.startMs).toBe(DAY_START);
    expect(summary.endMs).toBe(MIDDAY);
  });

  it("computes the success rate from finalized request outcomes", async () => {
    for (let i = 0; i < 8; i += 1) {
      await recordRoutingOutcome("success", MIDDAY - 5000 + i);
    }
    for (let i = 0; i < 2; i += 1) {
      await recordRoutingOutcome("error", MIDDAY - 4000 + i);
    }
    const summary = await getRoutingOutcomeSummary("day", MIDDAY);
    expect(summary.successCount).toBe(8);
    expect(summary.failureCount).toBe(2);
    expect(summary.totalCount).toBe(10);
    expect(summary.successRate).toBeCloseTo(0.8, 10);
  });

  it("counts a fallback success as one final success and never as a failure", async () => {
    await recordRoutingOutcome("success", MIDDAY - 100);
    const summary = await getRoutingOutcomeSummary("day", MIDDAY);
    expect(summary.successCount).toBe(9);
    expect(summary.failureCount).toBe(2);
    expect(summary.totalCount).toBe(11);
    expect(summary.successRate).toBeCloseTo(9 / 11, 10);
  });

  it("keeps finalized outcomes from other calendar days out of the day period", async () => {
    await recordRoutingOutcome("success", DAY_START - 13 * 3_600_000);
    await recordRoutingOutcome("error", DAY_START - 14 * 3_600_000);
    const day = await getRoutingOutcomeSummary("day", MIDDAY);
    expect(day.successCount).toBe(9);
    expect(day.failureCount).toBe(2);

    const all = await getRoutingOutcomeSummary("all", MIDDAY);
    expect(all.startMs).toBeNull();
    expect(all.endMs).toBeNull();
    expect(all.successCount).toBe(10);
    expect(all.failureCount).toBe(3);
    expect(all.totalCount).toBe(13);
  });

  it("uses the configured rolling window for recent outcomes", async () => {
    await db.updateSettings({ usagePeriodMode: "rolling" });
    try {
      const rolling = await getRoutingOutcomeSummary("day", MIDDAY);
      expect(rolling.mode).toBe("rolling");
      expect(rolling.startMs).toBe(MIDDAY - 86_400_000);
      // Everything recorded today sits inside the last 24 hours; yesterday's
      // morning rows fall outside the rolling window.
      expect(rolling.successCount).toBe(9);
      expect(rolling.failureCount).toBe(2);
    } finally {
      await db.updateSettings({ usagePeriodMode: "calendar" });
    }
  });

  it("accepts an injected timestamp for deterministic recording", async () => {
    const before = await getRoutingOutcomeSummary("day", MIDDAY);
    await recordRoutingOutcome("error", new Date(DAY_START + 60_000));
    const after = await getRoutingOutcomeSummary("day", MIDDAY);
    expect(after.failureCount).toBe(before.failureCount + 1);
    expect(after.successCount).toBe(before.successCount);
  });

  it("notifies the realtime stream channel after a finalized outcome", async () => {
    const listener = vi.fn();
    statsEmitter.on("routing", listener);
    try {
      await recordRoutingOutcome("success", MIDDAY - 1000);
      expect(listener).toHaveBeenCalledTimes(1);
    } finally {
      statsEmitter.off("routing", listener);
    }
  });
});

it("counts only finalized errors after the last success, including equal timestamps", async () => {
  const time = MIDDAY + 86_400_000;
  await recordRoutingOutcome("error", time - 1);
  await recordRoutingOutcome("success", time);
  await recordRoutingOutcome("error", time);
  await recordRoutingOutcome("error", time);
  expect(await getRoutingOutcomeSummary("day", time)).toMatchObject({
    failureCount: 3, consecutiveFailures: 2,
  });
  await recordRoutingOutcome("success", time);
  expect((await getRoutingOutcomeSummary("day", time)).consecutiveFailures).toBe(0);
});
