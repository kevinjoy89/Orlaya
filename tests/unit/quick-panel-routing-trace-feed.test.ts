// Routing snapshot enrichment with per-request attempt traces.
//
// A recent row only carries a trace when the gateway really recorded one for
// that request: a row without trace information stays traceId null instead of
// inventing an attempt sequence.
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

function insertConnection(): void {
  const now = iso(-86_400_000);
  adapter.run(
    `INSERT INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [D1, "openai", "oauth", "work", "work@example.org", 1, 1, "{}", now, now],
  );
}

async function insertDetail(id: string, offsetMs: number): Promise<void> {
  await db.saveRequestDetail({
    id,
    timestamp: iso(offsetMs),
    provider: "openai",
    model: "gpt-5.5",
    connectionId: D1,
    status: "success",
    latency: { ttft: 100, total: 3470 },
    tokens: { prompt_tokens: 8000, completion_tokens: 200 },
    request: { messages: [] },
    providerRequest: null,
    providerResponse: null,
    response: { content: "ok" },
  });
  const repo = await import("@/lib/db/repos/requestDetailsRepo.js");
  repo.flushRequestDetailsSync();
}

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-routing-trace-feed-"));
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
  insertConnection();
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

function recordTracedRequest(detailId: string): string {
  const requestId = "req-trace-1";
  traceStore.startRoutingTrace(requestId, MIDDAY - 4000);
  traceStore.beginRoutingAttempt(requestId, { model: "gpt-5.5", provider: "openai", account: "work@example.org" });
  traceStore.settleRoutingAttempt(requestId, 1, { outcome: "rate_limited", durationMs: 320 });
  traceStore.beginRoutingAttempt(requestId, { model: "gpt-5.5", provider: "openai", account: "backup@example.org" });
  traceStore.settleRoutingAttempt(requestId, 2, { outcome: "unavailable", durationMs: 810 });
  traceStore.beginRoutingAttempt(requestId, { model: "claude-opus", provider: "anthropic", account: "third@example.org" });
  traceStore.settleRoutingAttempt(requestId, 3, { outcome: "success", durationMs: 2340, promptTokens: 8000, completionTokens: 200 });
  traceStore.linkRoutingTraceDetail(detailId, requestId);
  traceStore.finishRoutingTrace(requestId, "success", MIDDAY);
  return requestId;
}

describe("routing snapshot — attempt traces", () => {
  it("attaches the real attempt sequence to the row that owns it", async () => {
    await insertDetail("detail-traced", -4000);
    recordTracedRequest("detail-traced");

    const snapshot = await summaryModule.buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });

    const row = snapshot.recent.find((item: any) => item.id === "detail-traced");
    expect(row).toBeDefined();
    expect(row.traceId).toBe("req-trace-1");
    expect(row.trace).toMatchObject({
      finalStatus: "success",
      fallbackCount: 2,
      totalDurationMs: 4000,
      availableTokens: 8200,
    });
    expect(row.trace.attempts.map((a: any) => a.index)).toEqual([1, 2, 3]);
    expect(row.trace.attempts.map((a: any) => a.outcome)).toEqual(["rate_limited", "unavailable", "success"]);
    expect(row.trace.attempts.map((a: any) => a.model)).toEqual(["gpt-5.5", "gpt-5.5", "claude-opus"]);
    expect(row.trace.attempts.map((a: any) => a.account)).toEqual([
      "w***@example.org",
      "b***@example.org",
      "t***@example.org",
    ]);
    expect(row.trace.attempts.map((a: any) => a.durationMs)).toEqual([320, 810, 2340]);
  });

  it("leaves a row without trace information untraced instead of inferring one", async () => {
    await insertDetail("detail-plain", -3000);
    const snapshot = await summaryModule.buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });
    const row = snapshot.recent.find((item: any) => item.id === "detail-plain");
    expect(row.traceId).toBeNull();
    expect(row.trace).toBeNull();
  });

  it("keeps the two concurrent rows on their own attempt sequences", async () => {
    await insertDetail("detail-a", -3000);
    await insertDetail("detail-b", -2000);
    for (const [requestId, detailId, account] of [
      ["req-a", "detail-a", "a@example.org"],
      ["req-b", "detail-b", "b@example.org"],
    ] as const) {
      traceStore.startRoutingTrace(requestId, MIDDAY - 3000);
      traceStore.beginRoutingAttempt(requestId, { model: "gpt-5.5", provider: "openai", account });
      traceStore.settleRoutingAttempt(requestId, 1, { outcome: "success", durationMs: 100, promptTokens: 1, completionTokens: 1 });
      traceStore.linkRoutingTraceDetail(detailId, requestId);
      traceStore.finishRoutingTrace(requestId, "success", MIDDAY - 1000);
    }

    const snapshot = await summaryModule.buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });
    const a = snapshot.recent.find((item: any) => item.id === "detail-a");
    const b = snapshot.recent.find((item: any) => item.id === "detail-b");
    expect(a.traceId).toBe("req-a");
    expect(b.traceId).toBe("req-b");
    expect(a.trace.attempts).toHaveLength(1);
    expect(b.trace.attempts).toHaveLength(1);
    expect(a.trace.attempts[0].account).toBe("a***@example.org");
    expect(b.trace.attempts[0].account).toBe("b***@example.org");
  });

  it("never exposes a body, credential or raw error through the trace", async () => {
    await insertDetail("detail-secret", -4000);
    recordTracedRequest("detail-secret");
    const snapshot = await summaryModule.buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toMatch(/"(request|providerRequest|providerResponse|response|apiKey|error)":/);
    expect(serialized).not.toContain("sk-");
  });

  it("does not trace a usage-only row that has no request detail", async () => {
    adapter.run(
      `INSERT INTO usageHistory(timestamp, provider, model, connectionId, status, promptTokens, completionTokens, tokens, meta)
       VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [iso(-1000), "openai", "gpt-5.5", D1, "ok", 10, 5, JSON.stringify({ prompt_tokens: 10, completion_tokens: 5 }), "{}"],
    );
    const snapshot = await summaryModule.buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });
    expect(snapshot.recent[0].traceId).toBeNull();
    expect(snapshot.recent[0].trace).toBeNull();
  });
});
