// In-memory request summaries feed the routing page.
//
// The gateway keeps the latest 100 request summaries in memory only. A request
// that never reached the request-detail table (observability disabled) must
// still show up as a recent row, and a restart must clear it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir: string;
let db: any;
let adapter: any;
let summaryModule: typeof import("@/server/quickPanel/routingSummary.js");
let traceStore: typeof import("@/server/quickPanel/routingTrace.js");

const MIDDAY = new Date(2026, 11, 17, 12, 0, 0).getTime();
const D1 = "conn-work";

function iso(offsetMs: number): string {
  return new Date(MIDDAY + offsetMs).toISOString();
}

function seedTrace(requestId: string, offsetMs: number, overrides: Record<string, unknown> = {}): void {
  const durationMs = (overrides.durationMs as number) ?? 500;
  traceStore.startRoutingTrace(requestId, MIDDAY + offsetMs);
  traceStore.beginRoutingAttempt(requestId, {
    model: (overrides.model as string) ?? "gpt-5.5",
    provider: (overrides.provider as string) ?? "openai",
    account: (overrides.account as string) ?? "work@example.org",
  });
  traceStore.settleRoutingAttempt(requestId, 1, {
    outcome: (overrides.outcome as any) ?? "success",
    durationMs,
    promptTokens: (overrides.promptTokens as number) ?? 100,
    completionTokens: (overrides.completionTokens as number) ?? 20,
  });
  traceStore.finishRoutingTrace(requestId, (overrides.finalStatus as any) ?? "success", MIDDAY + offsetMs + durationMs);
}

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-routing-memory-feed-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  const driver = await import("@/lib/db/driver.js");
  adapter = await driver.getAdapter();
  summaryModule = await import("@/server/quickPanel/routingSummary.js");
  traceStore = await import("@/server/quickPanel/routingTrace.js");
  if (global._connectionMapCache) global._connectionMapCache = { map: {}, ts: 0 };
  if (global._pendingRequests) global._pendingRequests = { byModel: {}, byAccount: {} };
  await db.updateSettings({ enableObservability: true });
  const now = iso(-86_400_000);
  adapter.run(
    `INSERT INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [D1, "openai", "oauth", "work", "work@example.org", 1, 1, "{}", now, now],
  );
});

beforeEach(() => {
  traceStore.__test__.reset();
  adapter.run(`DELETE FROM requestDetails`);
  adapter.run(`DELETE FROM usageHistory`);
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

describe("routing recent rows from the in-memory summaries", () => {
  it("shows a traced request that never reached the request-detail table", async () => {
    seedTrace("req-memory", -5000, { durationMs: 890 });

    const snapshot = await summaryModule.buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });

    expect(snapshot.recent).toHaveLength(1);
    const row = snapshot.recent[0];
    expect(row).toMatchObject({
      id: "trace-req-memory",
      traceId: "req-memory",
      model: "gpt-5.5",
      provider: "openai",
      status: "success",
      durationMs: 890,
      promptTokens: 100,
      completionTokens: 20,
      totalTokens: 120,
      account: "w***@example.org",
    });
    expect(row.trace.attempts).toHaveLength(1);
    expect(row.trace.finalStatus).toBe("success");
  });

  it("keeps the newest 10 of the in-memory summaries and drops the older ones", async () => {
    for (let i = 0; i < 14; i += 1) {
      seedTrace(`req-${i}`, -(20 - i) * 60_000, { model: `model-${i}` });
    }

    const snapshot = await summaryModule.buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });

    expect(snapshot.recent).toHaveLength(10);
    expect(snapshot.recent.map((row: any) => row.model)).toEqual([
      "model-13",
      "model-12",
      "model-11",
      "model-10",
      "model-9",
      "model-8",
      "model-7",
      "model-6",
      "model-5",
      "model-4",
    ]);
  });

  it("prefers the persisted row for a request that has both, without duplicating it", async () => {
    await db.saveRequestDetail({
      id: "detail-linked",
      timestamp: iso(-4000),
      provider: "openai",
      model: "gpt-5.5",
      connectionId: D1,
      status: "success",
      latency: { ttft: 100, total: 4000 },
      tokens: { prompt_tokens: 8000, completion_tokens: 200 },
      request: { messages: [] },
      providerResponse: null,
      response: { content: "ok" },
    });
    const repo = await import("@/lib/db/repos/requestDetailsRepo.js");
    repo.flushRequestDetailsSync();
    seedTrace("req-linked", -4000, { promptTokens: 8000, completionTokens: 200 });
    traceStore.linkRoutingTraceDetail("detail-linked", "req-linked");

    const snapshot = await summaryModule.buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });

    expect(snapshot.recent).toHaveLength(1);
    expect(snapshot.recent[0].id).toBe("detail-linked");
    expect(snapshot.recent[0].traceId).toBe("req-linked");
    expect(snapshot.recent[0].trace).not.toBeNull();
  });

  it("still shows persisted rows that have no trace, with a null trace", async () => {
    await db.saveRequestDetail({
      id: "detail-plain",
      timestamp: iso(-3000),
      provider: "openai",
      model: "gpt-5.5",
      connectionId: D1,
      status: "success",
      latency: { ttft: 100, total: 1200 },
      tokens: { prompt_tokens: 40, completion_tokens: 10 },
      request: { messages: [] },
      providerResponse: null,
      response: { content: "ok" },
    });
    const repo = await import("@/lib/db/repos/requestDetailsRepo.js");
    repo.flushRequestDetailsSync();
    seedTrace("req-other", -2000);

    const snapshot = await summaryModule.buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });

    expect(snapshot.recent.map((row: any) => row.id)).toEqual(["trace-req-other", "detail-plain"]);
    expect(snapshot.recent[1].traceId).toBeNull();
    expect(snapshot.recent[1].trace).toBeNull();
  });

  it("keeps the memory summaries capped at 100 requests", async () => {
    for (let i = 0; i < 105; i += 1) {
      seedTrace(`req-${i}`, -(200 - i) * 1000);
    }
    expect(traceStore.__test__.size()).toBe(100);
    expect(traceStore.getRoutingTrace("req-0")).toBeNull();
    expect(traceStore.getRoutingTrace("req-104")).not.toBeNull();
  });

  it("returns only persisted rows after the memory summaries are cleared by a restart", async () => {
    await db.saveRequestDetail({
      id: "detail-kept",
      timestamp: iso(-3000),
      provider: "openai",
      model: "gpt-5.5",
      connectionId: D1,
      status: "success",
      latency: { ttft: 100, total: 1200 },
      tokens: { prompt_tokens: 40, completion_tokens: 10 },
      request: { messages: [] },
      providerResponse: null,
      response: { content: "ok" },
    });
    const repo = await import("@/lib/db/repos/requestDetailsRepo.js");
    repo.flushRequestDetailsSync();
    seedTrace("req-gone", -2000);

    vi.resetModules();
    const freshTrace = await import("@/server/quickPanel/routingTrace.js");
    const freshSummary = await import("@/server/quickPanel/routingSummary.js");
    expect(freshTrace.getRoutingTrace("req-gone")).toBeNull();

    const snapshot = await freshSummary.buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });
    expect(snapshot.recent.map((row: any) => row.id)).toEqual(["detail-kept"]);
    expect(snapshot.recent[0].traceId).toBeNull();
  });

  it("counts a fallback-recovered request once as a final success", async () => {
    const routingOutcome = await import("@/server/quickPanel/routingOutcome.js");
    const before = await db.getRoutingOutcomeSummary("day", MIDDAY);

    // One request that failed on the first account and succeeded on the second.
    traceStore.startRoutingTrace("req-recovered", MIDDAY - 3000);
    traceStore.beginRoutingAttempt("req-recovered", { model: "gpt-5.5", provider: "openai", account: "a@example.org" });
    traceStore.settleRoutingAttempt("req-recovered", 1, { outcome: "rate_limited", durationMs: 320 });
    traceStore.beginRoutingAttempt("req-recovered", { model: "gpt-5.5", provider: "openai", account: "b@example.org" });
    traceStore.settleRoutingAttempt("req-recovered", 2, {
      outcome: "success",
      durationMs: 2340,
      promptTokens: 8000,
      completionTokens: 200,
    });
    traceStore.finishRoutingTrace("req-recovered", "success", MIDDAY);

    // The gateway records the outcome once, from the final response only. The
    // period window above ends at the fixture's MIDDAY anchor, so the row has
    // to carry that timestamp too: a real "now" past noon would land outside
    // the window and make this assertion depend on the wall clock.
    await routingOutcome.recordRoutedResponse(new Response("{}", { status: 200 }), new Date(MIDDAY));

    const after = await db.getRoutingOutcomeSummary("day", MIDDAY);
    expect(after.successCount).toBe(before.successCount + 1);
    expect(after.failureCount).toBe(before.failureCount);
    expect(after.totalCount).toBe(before.totalCount + 1);

    const trace = traceStore.getRoutingTrace("req-recovered")!;
    expect(trace.attempts).toHaveLength(2);
    expect(trace.fallbackCount).toBe(1);
  });

  it("attaches one trace to the newest row when several attempt details share it", async () => {
    // A failed attempt and the final successful attempt each persist a detail,
    // but they belong to the same request: only the newest row expands.
    for (const [id, offsetMs, status] of [
      ["detail-failed-attempt", -5000, "error"],
      ["detail-final-attempt", -4000, "success"],
    ] as const) {
      await db.saveRequestDetail({
        id,
        timestamp: iso(offsetMs),
        provider: "openai",
        model: "gpt-5.5",
        connectionId: D1,
        status,
        latency: { ttft: 100, total: 500 },
        tokens: { prompt_tokens: 0, completion_tokens: 0 },
        request: { messages: [] },
        providerResponse: null,
        response: { content: "x" },
      });
    }
    const repo = await import("@/lib/db/repos/requestDetailsRepo.js");
    repo.flushRequestDetailsSync();
    seedTrace("req-shared", -5000, { promptTokens: 10, completionTokens: 2 });
    traceStore.linkRoutingTraceDetail("detail-failed-attempt", "req-shared");
    traceStore.linkRoutingTraceDetail("detail-final-attempt", "req-shared");

    const snapshot = await summaryModule.buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });

    const finalRow = snapshot.recent.find((row: any) => row.id === "detail-final-attempt");
    const failedRow = snapshot.recent.find((row: any) => row.id === "detail-failed-attempt");
    expect(finalRow.traceId).toBe("req-shared");
    expect(finalRow.trace).not.toBeNull();
    expect(failedRow.traceId).toBeNull();
    expect(failedRow.trace).toBeNull();
  });
});
