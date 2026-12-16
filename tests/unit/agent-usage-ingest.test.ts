// agentUsageRepo.ingestAgentUsageEvents 契约测试:幂等去重、坏事件确认、
// 事件级对账(viaGateway/matchedUhId 一对一消耗)与汇总三口径。
// 用临时 DATA_DIR 走真实驱动链(与 db-concurrent 同款隔离方式)。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;
let usageDb;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-agent-usage-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  usageDb = await import("@/lib/usageDb.js");
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

const ev = (over = {}) => ({
  dedupeKey: "k1",
  tool: "claude",
  timestamp: "2026-11-08T02:00:00.000Z",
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

describe("agent usage ingest", () => {
  it("ingests an event and is idempotent on the same dedupeKey", async () => {
    const first = await usageDb.ingestAgentUsageEvents([ev()]);
    expect(first).toEqual({ accepted: 1, deduped: 0 });
    const second = await usageDb.ingestAgentUsageEvents([ev()]);
    expect(second).toEqual({ accepted: 0, deduped: 1 });

    const events = await usageDb.getAgentUsageEvents();
    expect(events).toHaveLength(1);
    expect(events[0].tool).toBe("claude");
    expect(events[0].inputTokens).toBe(100);
    expect(events[0].viaGateway).toBe(0);
    expect(typeof events[0].cost).toBe("number");
  });

  it("confirms malformed events as deduped instead of throwing", async () => {
    const bad = await usageDb.ingestAgentUsageEvents([
      { dedupeKey: "k-bad", tool: "", timestamp: "2026-11-08T02:00:00.000Z" },
      null,
    ]);
    // 缺关键字段与 null 都被确认推进(避免坏数据卡死采集游标)
    expect(bad).toEqual({ accepted: 0, deduped: 2 });
  });

  it("updates a growing snapshot without duplicating or accepting stale updates", async () => {
    const initial = ev({ dedupeKey: "snapshot-1", tool: "opencode", model: "snapshot-model", timestamp: "2026-11-08T02:30:00.000Z", inputTokens: 10, outputTokens: 1, cacheCreationTokens: 0, cacheReadTokens: 0, thinkingTokens: 0 });
    expect(await usageDb.ingestAgentUsageEvents([initial])).toEqual({ accepted: 1, deduped: 0 });
    await usageDb.saveRequestUsage({
      provider: "test",
      model: "snapshot-model",
      tokens: { prompt_tokens: 20, completion_tokens: 8 },
      timestamp: initial.timestamp,
      meta: { tool: "opencode" },
    });
    const complete = { ...initial, inputTokens: 20, outputTokens: 8 };
    expect(await usageDb.ingestAgentUsageEvents([complete])).toEqual({ accepted: 1, deduped: 0 });
    expect(await usageDb.ingestAgentUsageEvents([initial])).toEqual({ accepted: 0, deduped: 1 });
    expect(await usageDb.ingestAgentUsageEvents([{ ...complete, tool: "other", outputTokens: 99 }])).toEqual({ accepted: 0, deduped: 1 });
    const rows = (await usageDb.getAgentUsageEvents({ limit: 500 })).filter((row) => row.model === "snapshot-model");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ inputTokens: 20, outputTokens: 8, viaGateway: 1 });
  });

  it("reconciles an event 1:1 with a matching forwarded record", async () => {
    // 模拟转发侧:saveRequestUsage 写入 meta.tool 标注(detectClientTool 接线产物)
    // prompt_tokens 是 cache-inclusive(cached 是其子集),与事件侧 cache-exclusive 的
    // inputTokens 不同口径;218 exclusive + 528128 cached = 528346 inclusive
    await usageDb.saveRequestUsage({
      provider: "dsh-proxy",
      model: "deepseek-flash",
      tokens: { prompt_tokens: 528346, completion_tokens: 23, cached_tokens: 528128 },
      timestamp: "2026-11-08T03:00:00.000Z",
      meta: { tool: "dsh" },
    });
    const r = await usageDb.ingestAgentUsageEvents([
      ev({
        dedupeKey: "k-reconcile",
        tool: "dsh",
        model: "deepseek-flash",
        timestamp: "2026-11-08T03:00:00.000Z",
        inputTokens: 218,
        outputTokens: 23,
        cacheCreationTokens: 0,
        cacheReadTokens: 528128,
        thinkingTokens: 0,
      }),
    ]);
    expect(r.accepted).toBe(1);
    const [row] = await usageDb.getAgentUsageEvents({ limit: 50 });
    const matched = row.viaGateway === 1 ? row : null;
    expect(matched).toBeTruthy();

    // 对账消耗后:另一笔内容不同的事件不再命中已消耗记录。
    // 内容必须与上一条不同——内容指纹会拦下同内容的重复，那样就测不到对账了
    const r2 = await usageDb.ingestAgentUsageEvents([
      ev({
        dedupeKey: "k-reconcile-2",
        tool: "dsh",
        model: "deepseek-flash",
        timestamp: "2026-11-08T03:00:00.000Z",
        inputTokens: 218,
        outputTokens: 23,
        cacheCreationTokens: 0,
        cacheReadTokens: 528128,
        thinkingTokens: 7,
      }),
    ]);
    expect(r2.accepted).toBe(1);
    const rows = await usageDb.getAgentUsageEvents({ limit: 50 });
    const second = rows.find((x) => x.id !== matched.id && x.tool === "dsh");
    expect(second.viaGateway).toBe(0);
  });

  it("reconciles against a forwarded record that has no tool attribution", async () => {
    // detectClientTool 只识别少量客户端,其余工具的 meta.tool 恒为空;这类转发
    // 记录只能靠 model + tokens + 收窄后的 ±2s 窗口匹配
    await usageDb.saveRequestUsage({
      provider: "dsh-proxy",
      model: "glm-5.3",
      tokens: { prompt_tokens: 1000, completion_tokens: 50 },
      timestamp: "2026-11-08T04:00:00.000Z",
    });
    const r = await usageDb.ingestAgentUsageEvents([
      ev({
        dedupeKey: "k-reconcile-notool",
        tool: "opencode",
        model: "glm-5.3",
        timestamp: "2026-11-08T04:00:00.500Z",
        inputTokens: 1000,
        outputTokens: 50,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        thinkingTokens: 0,
      }),
    ]);
    expect(r.accepted).toBe(1);
    const rows = await usageDb.getAgentUsageEvents({ limit: 200 });
    const row = rows.find((x) => x.tool === "opencode" && x.model === "glm-5.3");
    expect(row.viaGateway).toBe(1);
  });

  it("reconciles through the client's requested model name", async () => {
    // 客户端要的是工具内部路由名 auto/xxx,上游解析成具体模型;网关把请求里的 model
    // 记进 meta.requestedModel,否则两边模型名永不相等,事件永远无法被认领
    await usageDb.saveRequestUsage({
      provider: "pi-proxy",
      model: "sensenova-6.8-flash-lite",
      tokens: { prompt_tokens: 2000, completion_tokens: 80 },
      timestamp: "2026-11-08T05:00:00.000Z",
      meta: { requestedModel: "auto/deepseek-v4.1-flash" },
    });
    const r = await usageDb.ingestAgentUsageEvents([
      ev({
        dedupeKey: "k-reconcile-reqmodel",
        tool: "pi",
        model: "auto/deepseek-v4.1-flash",
        timestamp: "2026-11-08T05:00:00.200Z",
        inputTokens: 2000,
        outputTokens: 80,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        thinkingTokens: 0,
      }),
    ]);
    expect(r.accepted).toBe(1);
    const rows = await usageDb.getAgentUsageEvents({ limit: 300 });
    const row = rows.find((x) => x.tool === "pi" && x.model === "auto/deepseek-v4.1-flash");
    expect(row.viaGateway).toBe(1);
  });

  it("reconciles when the requested model carries a provider prefix", async () => {
    // 请求里写的是 provider/model,事件侧是裸模型名:第三段条件按最后一个 '/' 切分
    await usageDb.saveRequestUsage({
      provider: "opencode-proxy",
      model: "glm-5.2",
      tokens: { prompt_tokens: 3000, completion_tokens: 90 },
      timestamp: "2026-11-08T06:00:00.000Z",
      meta: { requestedModel: "tokenrhythm/glm-5.2" },
    });
    const r = await usageDb.ingestAgentUsageEvents([
      ev({
        dedupeKey: "k-reconcile-prefixed",
        tool: "opencode",
        model: "glm-5.2",
        timestamp: "2026-11-08T06:00:00.150Z",
        inputTokens: 3000,
        outputTokens: 90,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        thinkingTokens: 0,
      }),
    ]);
    expect(r.accepted).toBe(1);
    const rows = await usageDb.getAgentUsageEvents({ limit: 400 });
    const row = rows.find((x) => x.tool === "opencode" && x.model === "glm-5.2");
    expect(row.viaGateway).toBe(1);
  });

  it("aggregates the three scopes and groups", async () => {
    const summary = await usageDb.getAgentUsageSummary();
    expect(summary.direct.requests).toBeGreaterThan(0);
    expect(summary.viaGateway.requests).toBeGreaterThan(0);
    expect(summary.total.requests).toBe(
      summary.direct.requests + summary.viaGateway.requests,
    );
    expect(summary.byTool.some((g) => g.key === "claude")).toBe(true);
    expect(summary.byTool.some((g) => g.key === "dsh")).toBe(true);
    expect(summary.byModel.some((g) => g.key === "deepseek-flash")).toBe(true);
  });
});

// 明细查询的时间窗口过滤:timestamp 存 UTC ISO 字符串,字符串比较即窗口语义
describe("agent usage events time window", () => {
  it("filters events by startDate/endDate window", async () => {
    await usageDb.ingestAgentUsageEvents([
      ev({ dedupeKey: "k-window-1", tool: "win", timestamp: "2026-11-01T00:00:00.000Z" }),
      ev({ dedupeKey: "k-window-2", tool: "win", timestamp: "2026-11-05T00:00:00.000Z" }),
      ev({ dedupeKey: "k-window-3", tool: "win", timestamp: "2026-11-10T00:00:00.000Z" }),
    ]);
    // 前面用例已写入其他 tool 的事件,统一按 tool="win" 圈定本组数据再断言
    const pick = (rows) =>
      rows.filter((r) => r.tool === "win").map((r) => r.timestamp).sort();

    // 不传窗口返回全部三条
    expect(pick(await usageDb.getAgentUsageEvents({ limit: 50 }))).toEqual([
      "2026-11-01T00:00:00.000Z",
      "2026-11-05T00:00:00.000Z",
      "2026-11-10T00:00:00.000Z",
    ]);

    // startDate 只留窗口后的两条
    expect(pick(await usageDb.getAgentUsageEvents({ startDate: "2026-11-04", limit: 50 }))).toEqual([
      "2026-11-05T00:00:00.000Z",
      "2026-11-10T00:00:00.000Z",
    ]);

    // endDate 只留窗口前的两条
    expect(pick(await usageDb.getAgentUsageEvents({ endDate: "2026-11-06", limit: 50 }))).toEqual([
      "2026-11-01T00:00:00.000Z",
      "2026-11-05T00:00:00.000Z",
    ]);

    // 窗口同时传取交集
    expect(
      pick(
        await usageDb.getAgentUsageEvents({
          startDate: "2026-11-04",
          endDate: "2026-11-06",
          limit: 50,
        }),
      ),
    ).toEqual(["2026-11-05T00:00:00.000Z"]);
  });
});

// 内容指纹去重：工具把父会话历史重放到 fork 时，会话 id 变了、dedupeKey 也就变了，
// 只有事件内容相同。dsh 的匿名 fork 与 pi 的 forks/ 都属于这种情况。
describe("agent usage content dedupe", () => {
  it("dedupes the same content under a different dedupeKey", async () => {
    const first = await usageDb.ingestAgentUsageEvents([
      ev({ dedupeKey: "cd-1", tool: "cdtwin", timestamp: "2026-11-07T01:00:00.000Z" }),
    ]);
    expect(first).toEqual({ accepted: 1, deduped: 0 });

    // 模拟 fork 重放：dedupeKey 与 sessionId 都变了，内容一字不差
    const replay = await usageDb.ingestAgentUsageEvents([
      ev({
        dedupeKey: "cd-2",
        sessionId: "s2",
        tool: "cdtwin",
        timestamp: "2026-11-07T01:00:00.000Z",
      }),
    ]);
    expect(replay).toEqual({ accepted: 0, deduped: 1 });

    const rows = (await usageDb.getAgentUsageEvents({ limit: 200 })).filter(
      (r) => r.tool === "cdtwin",
    );
    expect(rows).toHaveLength(1);
  });

  it("dedupes duplicate content inside one batch", async () => {
    // 同批次内两条内容相同：预先的 SELECT 看不到还没提交的兄弟行，
    // 真正拦住它的是唯一索引，所以这里同时校验 accepted 计数没有虚高
    const batch = await usageDb.ingestAgentUsageEvents([
      ev({ dedupeKey: "cd-3", tool: "cdbatch", timestamp: "2026-11-07T02:00:00.000Z" }),
      ev({
        dedupeKey: "cd-4",
        sessionId: "s3",
        tool: "cdbatch",
        timestamp: "2026-11-07T02:00:00.000Z",
      }),
    ]);
    expect(batch).toEqual({ accepted: 1, deduped: 1 });

    const rows = (await usageDb.getAgentUsageEvents({ limit: 200 })).filter(
      (r) => r.tool === "cdbatch",
    );
    expect(rows).toHaveLength(1);
  });

  it("keeps events that differ only in token counts", async () => {
    // 指纹包含五个 token 列，同秒同模型但用量不同必须分开计
    const r = await usageDb.ingestAgentUsageEvents([
      ev({ dedupeKey: "cd-5", tool: "cddistinct", timestamp: "2026-11-07T03:00:00.000Z" }),
      ev({
        dedupeKey: "cd-6",
        tool: "cddistinct",
        timestamp: "2026-11-07T03:00:00.000Z",
        inputTokens: 999,
      }),
    ]);
    expect(r).toEqual({ accepted: 2, deduped: 0 });
  });
});
