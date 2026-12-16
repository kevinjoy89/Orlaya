import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const execute = vi.hoisted(() => vi.fn());

vi.mock("../../engine/executors/index.js", () => ({
  getExecutor: () => ({ execute, noAuth: true }),
}));

const model = "gpt-4o-mini";
const provider = "openrouter";
const tokens = { prompt_tokens: 8, completion_tokens: 2 };
const firstChunk = {
  id: "test-completion",
  object: "chat.completion.chunk",
  model,
  choices: [{ index: 0, delta: { content: "hello" }, finish_reason: null }],
};
const finalChunk = {
  ...firstChunk,
  choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
  usage: tokens,
};

let dataDir: string;
let db: typeof import("@/lib/db/index.js");
let handleChatCore: typeof import("../../engine/handlers/chatCore.js").handleChatCore;
let requestRecorder: typeof import("@/server/inference/services/requestRecorder.js").requestRecorder;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "orlaya-chat-recorder-"));
  vi.stubEnv("DATA_DIR", dataDir);
  vi.stubEnv("ENABLE_REQUEST_LOGS", undefined);
  ({ handleChatCore } = await import("../../engine/handlers/chatCore.js"));
  ({ requestRecorder } = await import("@/server/inference/services/requestRecorder.js"));
  db = await import("@/lib/db/index.js");
  await db.initDb();
  await db.updateSettings({ enableObservability: true, observabilityBatchSize: 1 });
});

afterAll(() => {
  vi.unstubAllEnvs();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

function upstream(response: Response) {
  execute.mockResolvedValueOnce({
    response,
    url: "https://example.invalid/v1/chat/completions",
    headers: {},
    transformedBody: null,
  });
}

function completionStream() {
  return new Response(
    `data: ${JSON.stringify(firstChunk)}\n\ndata: ${JSON.stringify(finalChunk)}\n\ndata: [DONE]\n\n`,
    { headers: { "Content-Type": "text/event-stream" } },
  );
}

function chat(connectionId: string, stream: boolean, providerId = provider) {
  return handleChatCore({
    body: { model, messages: [{ role: "user", content: "hi" }], stream },
    modelInfo: { model, provider: providerId },
    credentials: {},
    connectionId,
    requestRecorder,
    log: { line: vi.fn(), errorLine: vi.fn() },
  });
}

async function expectRecordedSuccess(connectionId: string, expectedTokens?: typeof tokens) {
  await vi.waitFor(async () => {
    const history = (await db.getUsageHistory({ model })).filter((entry) => entry.connectionId === connectionId);
    expect(history).toHaveLength(1);
    if (expectedTokens) expect(history[0].tokens).toMatchObject(expectedTokens);

    const { details } = await db.getRequestDetails({ connectionId });
    expect(details).toHaveLength(1);
    expect(details[0]).toMatchObject({ status: "success", response: { content: "hello" } });
  });
}

describe("gateway chat request recorder", () => {
  it("records non-streaming usage and request details", async () => {
    upstream(Response.json({
      id: "test-completion",
      object: "chat.completion",
      model,
      choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
      usage: tokens,
    }));

    const result = await chat("non-stream", false);

    expect(result.success).toBe(true);
    expect(await result.response!.json()).toMatchObject({ choices: [{ message: { content: "hello" } }] });
    expect((await db.getActiveRequests()).pending.byAccount["non-stream"]).toBeUndefined();
    await expectRecordedSuccess("non-stream", tokens);
  });

  it("clears a completed stream and records usage and final details once", async () => {
    upstream(completionStream());

    const result = await chat("stream", true);

    expect(await result.response!.text()).toContain("hello");
    expect((await db.getActiveRequests()).pending.byAccount.stream).toBeUndefined();
    await expectRecordedSuccess("stream", tokens);
  });

  it("records finalized usage when upstream SSE is returned to the client as JSON", async () => {
    upstream(completionStream());

    const result = await chat("forced-stream", false, "openai");

    expect(await result.response!.json()).toMatchObject({ choices: [{ message: { content: "hello" } }] });
    expect((await db.getActiveRequests()).pending.byAccount["forced-stream"]).toBeUndefined();
    await expectRecordedSuccess("forced-stream", tokens);
  });

  it("clears a cancelled stream and records the partial response", async () => {
    const chunk = new TextEncoder().encode(`data: ${JSON.stringify(firstChunk)}\n\n`);
    upstream(new Response(new ReadableStream({
      start(controller) { controller.enqueue(chunk); },
    }), { headers: { "Content-Type": "text/event-stream" } }));

    const result = await chat("cancelled", true);
    const reader = result.response!.body!.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toContain("hello");
    expect((await db.getActiveRequests()).pending.byAccount.cancelled).toMatchObject({
      [`${model} (${provider})`]: 1,
    });

    await reader.cancel();

    expect((await db.getActiveRequests()).pending.byAccount.cancelled).toBeUndefined();
    await expectRecordedSuccess("cancelled");
  });

  it("clears a failed request and records its error detail", async () => {
    execute.mockRejectedValueOnce(new Error("test upstream error"));

    const result = await chat("failed", false);

    expect(result.success).toBe(false);
    expect((await db.getActiveRequests()).pending.byAccount.failed).toBeUndefined();
    await vi.waitFor(async () => {
      const { details } = await db.getRequestDetails({ connectionId: "failed" });
      expect(details).toMatchObject([{ status: "error", response: { error: "test upstream error" } }]);
    });
    expect((await db.getUsageHistory({ model })).some((entry) => entry.connectionId === "failed")).toBe(false);
  });
});
