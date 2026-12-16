import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
const originalNodeEnv = process.env.NODE_ENV;
let tempDir: string;
let db: any;
let createGatewayApp: (options: { rootDir: string }) => { dispatch: (request: Request) => Promise<Response> };
let routingOutcome: any;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-routing-wiring-"));
  process.env.DATA_DIR = tempDir;
  process.env.NODE_ENV = "development";
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  routingOutcome = await import("@/server/quickPanel/routingOutcome.js");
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

describe("finalized routing outcome wiring", () => {
  it("records only routed inference API calls, not model listing or dashboard calls", () => {
    const isRouted = routingOutcome.isRoutedInferenceRequest;
    expect(isRouted("POST", "/api/v1/chat/completions")).toBe(true);
    expect(isRouted("POST", "/api/v1/messages")).toBe(true);
    expect(isRouted("POST", "/api/v1/responses")).toBe(true);
    expect(isRouted("POST", "/api/v1/responses/compact")).toBe(true);
    expect(isRouted("POST", "/api/v1/embeddings")).toBe(true);
    expect(isRouted("POST", "/api/v1/images/generations")).toBe(true);
    expect(isRouted("POST", "/api/v1beta/models/gemini-2.5:generateContent")).toBe(true);

    expect(isRouted("GET", "/api/v1/models")).toBe(false);
    expect(isRouted("POST", "/api/v1/models")).toBe(false);
    expect(isRouted("GET", "/api/v1/models/info")).toBe(false);
    expect(isRouted("POST", "/api/v1/messages/count_tokens")).toBe(false);
    expect(isRouted("POST", "/api/settings")).toBe(false);
    expect(isRouted("POST", "/api/quick-panel/routing/summary")).toBe(false);
    expect(isRouted("OPTIONS", "/api/v1/chat/completions")).toBe(false);
    expect(isRouted("POST", "/api/v1beta/models")).toBe(false);
  });

  it("classifies the final HTTP response: success for 2xx/3xx, error otherwise", () => {
    const classify = routingOutcome.classifyRoutingOutcome;
    expect(classify(200)).toBe("success");
    expect(classify(201)).toBe("success");
    expect(classify(204)).toBe("success");
    expect(classify(302)).toBe("success");
    expect(classify(400)).toBe("error");
    expect(classify(401)).toBe("error");
    expect(classify(429)).toBe("error");
    expect(classify(499)).toBe("error");
    expect(classify(500)).toBe("error");
    expect(classify(502)).toBe("error");
  });

  it("records a fallback-recovered final response as one success and never a failure", async () => {
    const before = await db.getRoutingOutcomeSummary("day");
    await routingOutcome.recordRoutedResponse(new Response("{}", { status: 200 }));
    const after = await db.getRoutingOutcomeSummary("day");
    expect(after.successCount).toBe(before.successCount + 1);
    expect(after.failureCount).toBe(before.failureCount);
  });

  it("records an explicit failure response as a failure", async () => {
    const before = await db.getRoutingOutcomeSummary("day");
    await routingOutcome.recordRoutedResponse(new Response("{}", { status: 429 }));
    const after = await db.getRoutingOutcomeSummary("day");
    expect(after.successCount).toBe(before.successCount);
    expect(after.failureCount).toBe(before.failureCount + 1);
  });

  it("records the final outcome once when a routed request fails in the gateway pipeline", async () => {
    const app = createGatewayApp({ rootDir: tempDir });
    const before = await db.getRoutingOutcomeSummary("day");
    const response = await app.dispatch(
      new Request("http://127.0.0.1:20129/api/v1/embeddings", {
        method: "POST",
        headers: { "content-type": "application/json", host: "127.0.0.1:20129" },
        body: "{not-json",
      }),
    );
    expect(response.status).toBe(400);
    // The outcome write is fire-and-forget after the response is built.
    await new Promise((resolve) => setTimeout(resolve, 80));
    const after = await db.getRoutingOutcomeSummary("day");
    expect(after.successCount).toBe(before.successCount);
    expect(after.failureCount).toBe(before.failureCount + 1);
    expect(after.totalCount).toBe(before.totalCount + 1);
  });

  it("does not record non-routed public API calls as inference outcomes", async () => {
    const app = createGatewayApp({ rootDir: tempDir });
    const before = await db.getRoutingOutcomeSummary("all");
    const response = await app.dispatch(
      new Request("http://127.0.0.1:20129/api/v1/messages/count_tokens", {
        method: "POST",
        headers: { "content-type": "application/json", host: "127.0.0.1:20129" },
        body: JSON.stringify({ model: "claude", messages: [{ role: "user", content: "hello" }] }),
      }),
    );
    expect(response.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 30));
    const after = await db.getRoutingOutcomeSummary("all");
    expect(after.totalCount).toBe(before.totalCount);
  });
});
