// 迁移 003 契约测试：DSH 的 fork 重放事件按内容去重，保留最早一行；
// 不同 tool 或不同内容的事件不受影响。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-dedupe-migration-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  const database = await import("@/lib/db/index.js");
  await database.initDb();
  const { getAdapter } = await import("@/lib/db/driver.js");
  db = await getAdapter();
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

// 与 migration 002 的列顺序一致，供下面直接插入测试行
const insert = (row) => {
  db.run(
    `INSERT INTO agent_usage_events
     (dedupeKey, tool, model, timestamp, dateKey, inputTokens, outputTokens,
      cacheCreationTokens, cacheReadTokens, thinkingTokens, cost,
      sessionId, projectPath, viaGateway, matchedUhId, createdAt)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [
      row.dedupeKey,
      row.tool,
      row.model || "deepseek-v4",
      row.timestamp,
      row.dateKey || "2026-11-08",
      row.inputTokens || 0,
      row.outputTokens || 0,
      row.cacheCreationTokens || 0,
      row.cacheReadTokens || 0,
      row.thinkingTokens || 0,
      0,
      row.sessionId,
      row.projectPath || "/tmp/p",
      0,
      null,
      new Date().toISOString(),
    ],
  );
};

describe("migration 003 dedupe DSH replays", () => {
  it("keeps one copy per event content and leaves other tools alone", async () => {
    const base = {
      tool: "dsh",
      model: "deepseek-v4",
      timestamp: "2026-11-08T02:00:00.000Z",
      dateKey: "2026-11-08",
      inputTokens: 546,
      outputTokens: 1430,
      cacheReadTokens: 539520,
      projectPath: "/tmp/p",
    };
    // 父会话 + 两个 fork 分支：同一笔调用在三个流里各存一份
    insert({ ...base, dedupeKey: "session-parent#1", sessionId: "session-parent" });
    insert({ ...base, dedupeKey: "session-fork-a#1", sessionId: "session-fork-a" });
    insert({ ...base, dedupeKey: "session-fork-b#1", sessionId: "session-fork-b" });
    // 不同工具的同内容事件不应被跨工具合并
    insert({ ...base, dedupeKey: "session-other#1", tool: "claude", sessionId: "session-other" });
    // 同会话不同内容不应被删
    insert({ ...base, dedupeKey: "session-parent#2", sessionId: "session-parent", inputTokens: 999 });

    const { default: m003 } = await import("@/lib/db/migrations/003-dedupe-agent-usage-replays.js");
    m003.up(db);

    const rows = db.all(
      `SELECT dedupeKey FROM agent_usage_events WHERE tool = 'dsh' ORDER BY id`,
    );
    expect(rows.map((r) => r.dedupeKey)).toEqual([
      "session-parent#1",
      "session-parent#2",
    ]);
    // 其他工具的同内容事件保留
    const others = db.all(`SELECT dedupeKey FROM agent_usage_events WHERE tool = 'claude'`);
    expect(others).toHaveLength(1);
  });
});
