// getAgentTraySummary 契约测试：空表、五档窗口、字段映射与滑动窗口口径。
// 用临时 DATA_DIR 走真实驱动链（与 agent-usage-ingest 同款隔离方式）。
// 之所以是 .ts：本文件断言的是跨端契约（面板与托盘共用字段形状），
// 用类型把「同构字段」固定下来，避免以后改口径时静默漂移。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

// 托盘单档汇总：与 /api/usage/tray-summary 返回的 bucket 同构
interface TrayBucket {
  tokens: number;
  requests: number;
  prompt: number;
  completion: number;
  cached: number;
}

// 五档汇总：day/week/month/year 为窗口内，all 为全量
type TraySummary = Record<"day" | "week" | "month" | "year" | "all", TrayBucket>;

// 被测 db 模块用到的最小能力（真实导出远多于这些）
interface TrayDb {
  initDb: () => Promise<void>;
  getAgentTraySummary: () => Promise<TraySummary>;
  ingestAgentUsageEvents: (
    events: AgentUsageEvent[],
  ) => Promise<{ accepted: number }>;
  updateSettings: (patch: Record<string, unknown>) => Promise<void>;
}

// 驱动适配器的最小能力（这里只清表）
interface Adapter {
  run: (sql: string, params?: unknown[]) => unknown;
}

interface DriverModule {
  getAdapter: () => Promise<Adapter>;
}

// 采集事件的最小字段集：其余列由 repo 补默认值
interface AgentUsageEvent {
  dedupeKey: string;
  tool: string;
  timestamp: string;
  model: string;
  inputTokens: number;
  outputTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
  thinkingTokens: number;
  sessionId: string;
  projectPath: string;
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
let db: TrayDb;
let driver: DriverModule;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-agent-tray-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = (await import("@/lib/db/index.js")) as unknown as TrayDb;
  await db.initDb();
  driver = (await import("@/lib/db/driver.js")) as unknown as DriverModule;
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

const ZERO: TrayBucket = {
  tokens: 0,
  requests: 0,
  prompt: 0,
  completion: 0,
  cached: 0,
};

// 清空事件表：每个用例自己造数据，避免累计断言互相依赖
async function clearEvents(): Promise<void> {
  const adapter = await driver.getAdapter();
  adapter.run("DELETE FROM agent_usage_events");
}

const eventAt = (
  timestamp: string,
  over: Partial<AgentUsageEvent> = {},
): AgentUsageEvent => ({
  dedupeKey: `k-${timestamp}-${Math.random()}`,
  tool: "claude",
  timestamp,
  model: "claude-sonnet-4-5",
  inputTokens: 100,
  outputTokens: 50,
  cacheCreationTokens: 10,
  cacheReadTokens: 20,
  thinkingTokens: 5,
  sessionId: "s1",
  projectPath: "/tmp/p",
  ...over,
});

describe("agent tray summary", () => {
  it("returns zeroed buckets on an empty table", async () => {
    await clearEvents();
    const summary = await db.getAgentTraySummary();
    expect(Object.keys(summary).sort()).toEqual([
      "all",
      "day",
      "month",
      "week",
      "year",
    ]);
    for (const period of PERIODS) {
      expect(summary[period]).toEqual(ZERO);
    }
  });

  it("maps event tokens onto the Orlaya field shape", async () => {
    await clearEvents();
    const ingested = await db.ingestAgentUsageEvents([
      eventAt(new Date().toISOString()),
    ]);
    expect(ingested.accepted).toBe(1);

    const summary = await db.getAgentTraySummary();
    // prompt 含缓存三类之和；tokens = prompt + completion（不含思考 token）
    const expected: TrayBucket = {
      tokens: 180,
      requests: 1,
      prompt: 130,
      completion: 50,
      cached: 20,
    };
    for (const period of PERIODS) {
      expect(summary[period]).toEqual(expected);
    }
  });

  it("counts events regardless of their viaGateway flag", async () => {
    await clearEvents();
    const now = new Date().toISOString();
    await db.ingestAgentUsageEvents([
      eventAt(now),
      // 内容不同才不会被 ingest 的内容去重挡掉
      eventAt(now, { sessionId: "s2", outputTokens: 30 }),
    ]);
    // ingest 的 viaGateway 由对账推导，这里直接把最新一行标成「经网关」
    const adapter = await driver.getAdapter();
    adapter.run(
      "UPDATE agent_usage_events SET viaGateway = 1 WHERE rowid = (SELECT MAX(rowid) FROM agent_usage_events)",
    );

    const summary = await db.getAgentTraySummary();
    // 本地会话口径是事件级合计，不按是否经 Orlaya 过滤
    expect(summary.day).toEqual({
      tokens: 340,
      requests: 2,
      prompt: 260,
      completion: 80,
      cached: 40,
    });
  });

  it("excludes events outside the calendar windows from all but total", async () => {
    await clearEvents();
    await db.ingestAgentUsageEvents([
      eventAt(new Date().toISOString()),
      eventAt("2020-01-01T00:00:00.000Z"),
    ]);

    const summary = await db.getAgentTraySummary();
    expect(summary.day.requests).toBe(1);
    expect(summary.week.requests).toBe(1);
    expect(summary.month.requests).toBe(1);
    expect(summary.year.requests).toBe(1);
    expect(summary.all.requests).toBe(2);
    expect(summary.all.tokens).toBe(360);
  });

  it("follows the rolling period mode shared with the dashboard", async () => {
    await clearEvents();
    await db.updateSettings({ usagePeriodMode: "rolling" });
    try {
      // 三天前：落在滑动窗口的「周」内，不在「过去 24 小时」内
      const threeDaysAgo = new Date(Date.now() - 3 * 86400000).toISOString();
      await db.ingestAgentUsageEvents([eventAt(threeDaysAgo)]);

      const summary = await db.getAgentTraySummary();
      expect(summary.day.requests).toBe(0);
      expect(summary.week.requests).toBe(1);
      expect(summary.all.requests).toBe(1);
    } finally {
      await db.updateSettings({ usagePeriodMode: "calendar" });
    }
  });
});
