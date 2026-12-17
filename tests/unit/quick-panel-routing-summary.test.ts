import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir: string;
let db: any;
let adapter: any;
let saveRequestDetail: (detail: any) => Promise<void>;
let flushRequestDetailsSync: () => number;
let buildQuickPanelRoutingSnapshot: (options: {
  requestUrl: string | URL;
  period?: string;
  limit?: number;
  now?: number;
}) => Promise<any>;
let parseRoutingQuery: (params: URLSearchParams) => any;
let maskAccountLabel: (value: string | null | undefined) => string;

const MIDDAY = new Date(2026, 11, 17, 12, 0, 0).getTime();
const D1 = "conn-work";
const D2 = "conn-personal";
const SECRET_BODY = "TOP_SECRET_PROMPT_BODY_9f8e7d";
const SECRET_ERROR = "RAW_UPSTREAM_ERROR_STACK_6c5b4a";
const SECRET_KEY = "sk-live-secret-key-7f6e5d4c";
const SECRET_EMAIL = "work@example.org";
const SECRET_NAME = "Personal Account Name";

function iso(offsetMs: number): string {
  return new Date(MIDDAY + offsetMs).toISOString();
}

function insertConnection(id: string, name: string, email: string): void {
  const now = iso(-86_400_000);
  adapter.run(
    `INSERT INTO providerConnections(id, provider, authType, name, email, priority, isActive, data, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, "openai", "oauth", name, email, 1, 1, "{}", now, now],
  );
}

function insertUsage(overrides: Record<string, unknown> = {}): number {
  const row = {
    timestamp: iso(-1000),
    provider: "openai",
    model: "gpt-5",
    connectionId: D1,
    status: "ok",
    promptTokens: 100,
    completionTokens: 20,
    requestDetailId: null,
    meta: "{}",
    tokens: JSON.stringify({ prompt_tokens: 100, completion_tokens: 20 }),
    ...overrides,
  } as any;
  adapter.run(
    `INSERT INTO usageHistory(timestamp, provider, model, connectionId, status, promptTokens, completionTokens, tokens, requestDetailId, meta)
     VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.timestamp,
      row.provider,
      row.model,
      row.connectionId,
      row.status,
      row.promptTokens,
      row.completionTokens,
      row.tokens,
      row.requestDetailId,
      row.meta,
    ],
  );
  return Number(adapter.get(`SELECT last_insert_rowid() AS id`)?.id || 0);
}

async function insertDetail(overrides: Record<string, unknown> = {}): Promise<string> {
  const detail = {
    id: overrides.id || `detail-${Math.random().toString(36).slice(2, 10)}`,
    timestamp: iso(-1000),
    provider: "openai",
    model: "gpt-5",
    connectionId: D1,
    status: "success",
    latency: { ttft: 120, total: 890 },
    tokens: { prompt_tokens: 100, completion_tokens: 20, cached_tokens: 10 },
    request: { messages: [{ role: "user", content: SECRET_BODY }] },
    providerRequest: { input: SECRET_BODY },
    providerResponse: { error: SECRET_ERROR, raw: SECRET_BODY },
    response: { error: SECRET_ERROR, body: SECRET_BODY },
    apiKey: SECRET_KEY,
    ...overrides,
  };
  await saveRequestDetail(detail);
  flushRequestDetailsSync();
  return detail.id;
}

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-routing-summary-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  const driver = await import("@/lib/db/driver.js");
  adapter = await driver.getAdapter();
  saveRequestDetail = db.saveRequestDetail;
  const requestDetailsRepo = await import("@/lib/db/repos/requestDetailsRepo.js");
  flushRequestDetailsSync = requestDetailsRepo.flushRequestDetailsSync;
  const summaryModule = await import("@/server/quickPanel/routingSummary.js");
  buildQuickPanelRoutingSnapshot = summaryModule.buildQuickPanelRoutingSnapshot;
  parseRoutingQuery = summaryModule.parseRoutingQuery;
  maskAccountLabel = summaryModule.maskAccountLabel;

  if (global._connectionMapCache) global._connectionMapCache = { map: {}, ts: 0 };
  if (global._pendingRequests) global._pendingRequests = { byModel: {}, byAccount: {} };
  await db.updateSettings({ enableObservability: true });
  insertConnection(D1, "", SECRET_EMAIL);
  insertConnection(D2, "", "personal@example.org");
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

describe("quick panel routing summary — gateway address and period", () => {
  it("reports the actual loopback port and a copyable API base address", async () => {
    const snapshot = await buildQuickPanelRoutingSnapshot({
      requestUrl: `http://127.0.0.1:20129/api/quick-panel/routing/summary`,
      now: MIDDAY,
    });
    expect(snapshot.gateway).toEqual({
      port: 20129,
      apiBaseUrl: "http://127.0.0.1:20129/v1",
    });
    expect(snapshot.gateway.apiBaseUrl).not.toMatch(/key|token|authorization|secret/i);
  });

  it("never reflects a forged Host header into the copyable address", async () => {
    const snapshot = await buildQuickPanelRoutingSnapshot({
      requestUrl: `http://evil.example:20129/api/quick-panel/routing/summary`,
      now: MIDDAY,
    });
    expect(snapshot.gateway.apiBaseUrl).toBe("http://127.0.0.1:20129/v1");
  });

  it("carries an explicit period and finalized outcome success rate", async () => {
    await db.recordRoutingOutcome("success", MIDDAY - 3000);
    await db.recordRoutingOutcome("success", MIDDAY - 2000);
    await db.recordRoutingOutcome("error", MIDDAY - 1000);
    const snapshot = await buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      period: "day",
      now: MIDDAY,
    });
    expect(snapshot.period).toMatchObject({
      period: "day",
      mode: "calendar",
      successCount: 2,
      failureCount: 1,
      totalCount: 3,
      successRate: 2 / 3,
    });
    expect(snapshot.period.startMs).toBe(new Date(2026, 11, 17).getTime());
    expect(snapshot.period.endMs).toBe(MIDDAY);
    expect(typeof snapshot.observedAt).toBe("string");
  });
});

describe("quick panel routing summary — recent requests and masking", () => {
  it("returns the latest 10 requests with model, provider, status, duration and tokens", async () => {
    // Existing rows from earlier cases are not needed here: insert a fresh
    // ordered batch and read through the default limit.
    adapter.run(`DELETE FROM usageHistory`);
    adapter.run(`DELETE FROM routingOutcomes`);
    // Clear persisted details by deleting through the adapter.
    adapter.run(`DELETE FROM requestDetails`);
    for (let i = 0; i < 12; i += 1) {
      await insertDetail({
        id: `recent-${i}`,
        timestamp: iso(-(12 - i) * 60_000),
        model: `model-${i}`,
        latency: { ttft: 100, total: 500 + i },
        tokens: { prompt_tokens: 100 + i, completion_tokens: 20 + i },
        status: i === 11 ? "error" : "success",
      });
    }
    const snapshot = await buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });
    expect(snapshot.recent).toHaveLength(10);
    expect(snapshot.recent[0]).toMatchObject({
      id: "recent-11",
      traceId: null,
      model: "model-11",
      provider: "openai",
      status: "error",
      durationMs: 511,
      promptTokens: 111,
      completionTokens: 31,
      totalTokens: 142,
      account: "w***@example.org",
    });
    expect(snapshot.recent[9].id).toBe("recent-2");
    expect(snapshot.recent.map((r: any) => r.timestamp)).toEqual(
      [...snapshot.recent.map((r: any) => r.timestamp)].sort().reverse(),
    );

    const limited = await buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      limit: 3,
      now: MIDDAY,
    });
    expect(limited.recent.map((r: any) => r.id)).toEqual(["recent-11", "recent-10", "recent-9"]);
  });

  it("masks accounts and strips bodies, keys and raw errors from the payload", async () => {
    const snapshot = await buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });
    const serialized = JSON.stringify(snapshot);
    expect(serialized).not.toContain(SECRET_BODY);
    expect(serialized).not.toContain(SECRET_ERROR);
    expect(serialized).not.toContain(SECRET_KEY);
    expect(serialized).not.toContain(SECRET_EMAIL);
    expect(serialized).not.toContain(SECRET_NAME);
    expect(serialized).not.toMatch(/"(request|providerRequest|providerResponse|response|rawError|apiKey)":/);
    expect(serialized).toContain("w***@example.org");
  });

  it("allows only the documented snapshot and item fields", async () => {
    const snapshot = await buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      limit: 1,
      now: MIDDAY,
    });
    expect(Object.keys(snapshot).sort()).toEqual(["gateway", "inFlight", "observedAt", "period", "recent"]);
    expect(Object.keys(snapshot.gateway).sort()).toEqual(["apiBaseUrl", "port"]);
    expect(Object.keys(snapshot.period).sort()).toEqual([
      "consecutiveFailures",
      "endMs",
      "failureCount",
      "mode",
      "period",
      "startMs",
      "successCount",
      "successRate",
      "totalCount",
    ]);
    expect(Object.keys(snapshot.recent[0]).sort()).toEqual([
      "account",
      "completionTokens",
      "durationMs",
      "id",
      "model",
      "promptTokens",
      "provider",
      "status",
      "timestamp",
      "totalTokens",
      "trace",
      "traceId",
    ]);
  });

  it("falls back to usage records when no request detail exists", async () => {
    adapter.run(`DELETE FROM requestDetails`);
    adapter.run(`DELETE FROM usageHistory`);
    insertUsage({
      timestamp: iso(-5_000),
      provider: "anthropic",
      model: "claude-sonnet",
      connectionId: D2,
      status: "ok",
      promptTokens: 250,
      completionTokens: 50,
      meta: JSON.stringify({ durationMs: 456 }),
    });
    insertUsage({
      timestamp: iso(-2_000),
      provider: "openai",
      model: "gpt-4o",
      connectionId: D1,
      status: "error",
      promptTokens: 0,
      completionTokens: 0,
    });
    const snapshot = await buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });
    expect(snapshot.recent).toHaveLength(2);
    expect(snapshot.recent[0]).toMatchObject({
      model: "gpt-4o",
      provider: "openai",
      status: "error",
      durationMs: null,
      totalTokens: 0,
      account: "w***@example.org",
      traceId: null,
    });
    expect(snapshot.recent[1]).toMatchObject({
      model: "claude-sonnet",
      provider: "anthropic",
      status: "success",
      durationMs: 456,
      promptTokens: 250,
      completionTokens: 50,
      totalTokens: 300,
      account: "p***@example.org",
    });
  });

  it("does not duplicate a usage row linked to a request detail", async () => {
    adapter.run(`DELETE FROM requestDetails`);
    adapter.run(`DELETE FROM usageHistory`);
    const detailId = await insertDetail({
      id: "linked-detail",
      timestamp: iso(-4_000),
      model: "gpt-5",
      latency: { ttft: 50, total: 1200 },
      tokens: { prompt_tokens: 40, completion_tokens: 10 },
    });
    insertUsage({
      timestamp: iso(-4_000),
      model: "gpt-5",
      requestDetailId: detailId,
      promptTokens: 40,
      completionTokens: 10,
    });
    const snapshot = await buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });
    expect(snapshot.recent).toHaveLength(1);
    expect(snapshot.recent[0]).toMatchObject({
      id: "linked-detail",
      durationMs: 1200,
      totalTokens: 50,
    });
  });

  it("includes a buffered detail before the batch flush writes it", async () => {
    adapter.run(`DELETE FROM requestDetails`);
    adapter.run(`DELETE FROM usageHistory`);
    const bufferedId = "buffered-detail";
    await saveRequestDetail({
      id: bufferedId,
      timestamp: iso(-1000),
      provider: "google",
      model: "gemini-pro",
      connectionId: D1,
      status: "success",
      latency: { ttft: 20, total: 320 },
      tokens: { prompt_tokens: 12, completion_tokens: 8 },
      request: { messages: [{ role: "user", content: SECRET_BODY }] },
    });
    const snapshot = await buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });
    expect(snapshot.recent).toHaveLength(1);
    expect(snapshot.recent[0]).toMatchObject({
      id: bufferedId,
      model: "gemini-pro",
      durationMs: 320,
      totalTokens: 20,
    });
    expect(JSON.stringify(snapshot)).not.toContain(SECRET_BODY);
    flushRequestDetailsSync();
  });
});

describe("quick panel routing summary — in-flight requests", () => {
  it("groups concurrent requests and exposes only masked accounts", async () => {
    adapter.run(`DELETE FROM requestDetails`);
    adapter.run(`DELETE FROM usageHistory`);
    global._connectionMapCache = { map: {}, ts: 0 };
    db.trackPendingRequest("gpt-4o", "openai", D1, true);
    db.trackPendingRequest("gpt-4o", "openai", D1, true);
    db.trackPendingRequest("claude-sonnet", "anthropic", D2, true);
    try {
      const snapshot = await buildQuickPanelRoutingSnapshot({
        requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
        now: MIDDAY,
      });
      expect(snapshot.inFlight.total).toBe(3);
      expect(snapshot.inFlight.requests).toHaveLength(2);
      const work = snapshot.inFlight.requests.find((r: any) => r.model === "gpt-4o");
      const personal = snapshot.inFlight.requests.find((r: any) => r.model === "claude-sonnet");
      expect(work).toMatchObject({ provider: "openai", count: 2, account: "w***@example.org" });
      expect(personal).toMatchObject({ provider: "anthropic", count: 1, account: "p***@example.org" });
      expect(Object.keys(work).sort()).toEqual(["account", "count", "model", "provider"]);
      const serialized = JSON.stringify(snapshot);
      expect(serialized).not.toContain(SECRET_EMAIL);
      expect(serialized).not.toContain(SECRET_NAME);
    } finally {
      db.trackPendingRequest("gpt-4o", "openai", D1, false);
      db.trackPendingRequest("gpt-4o", "openai", D1, false);
      db.trackPendingRequest("claude-sonnet", "anthropic", D2, false);
    }
  });

  it("reports an empty in-flight list when there is zero traffic", async () => {
    adapter.run(`DELETE FROM requestDetails`);
    adapter.run(`DELETE FROM usageHistory`);
    const snapshot = await buildQuickPanelRoutingSnapshot({
      requestUrl: "http://127.0.0.1:20129/api/quick-panel/routing/summary",
      now: MIDDAY,
    });
    expect(snapshot.inFlight).toEqual({ total: 0, requests: [] });
    expect(snapshot.recent).toEqual([]);
  });
});

describe("quick panel routing helpers", () => {
  it("normalizes query defaults and rejects invalid period or limit", () => {
    expect(parseRoutingQuery(new URLSearchParams(""))).toEqual({ ok: true, period: "day", limit: 10 });
    expect(parseRoutingQuery(new URLSearchParams("period=week&limit=5"))).toEqual({
      ok: true,
      period: "week",
      limit: 5,
    });
    expect(parseRoutingQuery(new URLSearchParams("period=decade")).ok).toBe(false);
    expect(parseRoutingQuery(new URLSearchParams("limit=0")).ok).toBe(false);
    expect(parseRoutingQuery(new URLSearchParams("limit=21")).ok).toBe(false);
    expect(parseRoutingQuery(new URLSearchParams("limit=abc")).ok).toBe(false);
    expect(parseRoutingQuery(new URLSearchParams("limit=1.5")).ok).toBe(false);
  });

  it("masks email and display-name accounts", () => {
    expect(maskAccountLabel("work@example.org")).toBe("w***@example.org");
    expect(maskAccountLabel("personal.account+tag@example.org")).toBe("p***@example.org");
    expect(maskAccountLabel("Personal Account Name")).toBe("P***");
    expect(maskAccountLabel("Account 1a2b3c4d...")).toBe("Account 1a2b3c4d...");
    expect(maskAccountLabel("")).toBe("Account");
    expect(maskAccountLabel(null)).toBe("Account");
  });
});
