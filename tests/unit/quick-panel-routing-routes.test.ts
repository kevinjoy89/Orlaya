import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
const originalNodeEnv = process.env.NODE_ENV;
let tempDir: string;
let db: any;
let statsEmitter: any;
let summaryGET: (request: Request) => Promise<Response>;
let streamGET: (request: Request) => Promise<Response>;
let createGatewayApp: (options: { rootDir: string }) => { dispatch: (request: Request) => Promise<Response> };

function countListeners(emitter: any, event: string): number {
  return typeof emitter.listenerCount === "function" ? emitter.listenerCount(event) : 0;
}

function parseDataFrame(frame: string): any {
  const data = frame
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice("data:".length).trim())
    .join("");
  return JSON.parse(data);
}

async function readFrame(reader: ReadableStreamDefaultReader<Uint8Array>, decoder: TextDecoder, timeoutMs = 2000): Promise<string> {
  let buffer = "";
  const deadline = Date.now() + timeoutMs;
  while (!buffer.includes("\n\n")) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(`timed out waiting for SSE frame; partial=${buffer}`);
    const result = await Promise.race([
      reader.read(),
      new Promise<never>((_, reject) => setTimeout(() => reject(new Error("timed out waiting for SSE frame")), remaining)),
    ]);
    if (result.done) throw new Error(`SSE stream ended; partial=${buffer}`);
    buffer += decoder.decode(result.value, { stream: true });
  }
  const index = buffer.indexOf("\n\n");
  return buffer.slice(0, index);
}

async function readDataUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  decoder: TextDecoder,
  predicate: (snapshot: any) => boolean,
  timeoutMs = 3000,
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const frame = await readFrame(reader, decoder, Math.max(50, deadline - Date.now()));
    if (!frame.includes("data:")) continue;
    const snapshot = parseDataFrame(frame);
    if (predicate(snapshot)) return snapshot;
  }
  throw new Error("timed out waiting for matching SSE snapshot");
}

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-routing-routes-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  statsEmitter = db.statsEmitter;
  const summaryRoute = await import("@/server/routes/api/quick-panel/routing/summary/route.js");
  const streamRoute = await import("@/server/routes/api/quick-panel/routing/stream/route.js");
  summaryGET = summaryRoute.GET;
  streamGET = streamRoute.GET;
  const appModule = await import("@/server/app.js");
  createGatewayApp = appModule.createGatewayApp;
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
  if (originalNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalNodeEnv;
});

describe("quick panel routing summary route", () => {
  it("returns the sanitized snapshot from the actual request origin without caching", async () => {
    await db.recordRoutingOutcome("success");
    const response = await summaryGET(
      new Request("http://127.0.0.1:20129/api/quick-panel/routing/summary?period=day&limit=5"),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(response.headers.get("cache-control")).toBe("no-store");
    const payload = await response.json();
    expect(payload.gateway).toEqual({ port: 20129, apiBaseUrl: "http://127.0.0.1:20129/v1" });
    expect(payload.period).toMatchObject({ period: "day", totalCount: 1, successCount: 1, failureCount: 0 });
    expect(Array.isArray(payload.recent)).toBe(true);
    expect(payload.recent.length).toBeLessThanOrEqual(5);
    expect(payload.observation ?? payload.observedAt).toBeTruthy();
  });

  it("rejects invalid period and limit query values with 400", async () => {
    const badPeriod = await summaryGET(
      new Request("http://127.0.0.1:20129/api/quick-panel/routing/summary?period=decade"),
    );
    expect(badPeriod.status).toBe(400);
    expect(await badPeriod.json()).toEqual({ error: "Invalid period" });

    const badLimit = await summaryGET(
      new Request("http://127.0.0.1:20129/api/quick-panel/routing/summary?limit=0"),
    );
    expect(badLimit.status).toBe(400);
    expect(await badLimit.json()).toEqual({ error: "Invalid limit" });
  });
});

describe("quick panel routing live stream route", () => {
  it("pushes an initial sanitized snapshot and updates on routing events until cancelled", async () => {
    const before = {
      update: countListeners(statsEmitter, "update"),
      pending: countListeners(statsEmitter, "pending"),
      routing: countListeners(statsEmitter, "routing"),
    };
    const abort = new AbortController();
    const response = await streamGET(
      new Request("http://127.0.0.1:20129/api/quick-panel/routing/stream", { signal: abort.signal }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(response.headers.get("cache-control")).toContain("no-store");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    try {
      const first = parseDataFrame(await readFrame(reader, decoder));
      expect(first.gateway.port).toBe(20129);
      expect(first.period.period).toBe("day");
      const failuresBefore = first.period.failureCount;

      await db.recordRoutingOutcome("error");
      const updated = await readDataUntil(reader, decoder, (s) => s.period.failureCount === failuresBefore + 1);
      expect(updated.period.failureCount).toBe(failuresBefore + 1);

      db.trackPendingRequest("gpt-4o", "openai", "conn-stream", true);
      statsEmitter.emit("pending");
      const active = await readDataUntil(reader, decoder, (s) => s.inFlight.total >= 1);
      expect(active.inFlight.requests.length).toBeGreaterThanOrEqual(1);
      for (const item of active.inFlight.requests) {
        expect(item.account).not.toContain("@example");
      }
      db.trackPendingRequest("gpt-4o", "openai", "conn-stream", false);
    } finally {
      await reader.cancel();
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(countListeners(statsEmitter, "update")).toBe(before.update);
    expect(countListeners(statsEmitter, "pending")).toBe(before.pending);
    expect(countListeners(statsEmitter, "routing")).toBe(before.routing);
  });

  it("cleans up its listeners when the request signal aborts", async () => {
    const before = countListeners(statsEmitter, "routing");
    const abort = new AbortController();
    const response = await streamGET(
      new Request("http://127.0.0.1:20129/api/quick-panel/routing/stream", { signal: abort.signal }),
    );
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    await readFrame(reader, decoder);
    abort.abort();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(countListeners(statsEmitter, "routing")).toBe(before);
    try {
      await reader.cancel();
    } catch {
      // the aborted stream may already be closed
    }
  });

  it("rejects invalid stream query values before opening the event stream", async () => {
    const response = await streamGET(
      new Request("http://127.0.0.1:20129/api/quick-panel/routing/stream?period=decade"),
    );
    expect(response.status).toBe(400);
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ error: "Invalid period" });
  });
});

describe("quick panel routing authorization", () => {
  it("denies unauthenticated summary and stream access with 401", async () => {
    const app = createGatewayApp({ rootDir: tempDir });
    for (const pathName of [
      "/api/quick-panel/routing/summary",
      "/api/quick-panel/routing/stream",
    ]) {
      const response = await app.dispatch(
        new Request(`http://127.0.0.1:20129${pathName}`, { headers: { accept: "application/json" } }),
      );
      expect(response.status, pathName).toBe(401);
      expect(await response.json(), pathName).toEqual({ error: "Unauthorized" });
    }
  });
});
