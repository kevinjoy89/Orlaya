// Request-scoped routing trace wiring.
//
// One gateway request must correlate the attempts it really made: account
// switches, model fallbacks and request-level retries all append to the same
// trace, while a concurrent request keeps its own sequence. The trace is
// memory-only, so nothing here may reach SQLite.
import { beforeEach, describe, expect, it, vi } from "vitest";

const { chatCoreMock, settingsMock, credentialsMock, comboModelsMock, modelInfoMock } = vi.hoisted(() => ({
  chatCoreMock: vi.fn(),
  settingsMock: vi.fn(),
  credentialsMock: vi.fn(),
  comboModelsMock: vi.fn(),
  modelInfoMock: vi.fn(),
}));

vi.mock("../../engine/handlers/chatCore.js", () => ({ handleChatCore: chatCoreMock }));
vi.mock("@/lib/localDb", () => ({ getSettings: settingsMock, getProviderConnectionById: vi.fn(async () => null) }));
vi.mock("../../src/server/inference/services/model.js", () => ({
  getModelInfo: modelInfoMock,
  getComboModels: comboModelsMock,
}));
vi.mock("../../src/server/inference/services/auth.js", () => ({
  getProviderCredentials: credentialsMock,
  markAccountUnavailable: vi.fn(async () => ({ shouldFallback: true })),
  clearAccountError: vi.fn(async () => {}),
  extractApiKey: vi.fn(() => null),
  isValidApiKey: vi.fn(async () => true),
}));
vi.mock("../../src/server/inference/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: vi.fn(async (_p, c) => c),
  updateProviderCredentials: vi.fn(async () => {}),
}));
vi.mock("../../src/server/inference/services/antigravityQuota.js", () => ({
  handleAntigravityQuotaError: vi.fn(async () => null),
  clearAntigravityStrikes: vi.fn(),
}));
vi.mock("engine/services/projectId.js", () => ({ getProjectIdForConnection: vi.fn(async () => null) }));
vi.mock("engine/utils/bypassHandler.js", () => ({ handleBypassRequest: vi.fn(() => null) }));
vi.mock("@/lib/headroom/detect", () => ({ DEFAULT_HEADROOM_URL: "http://localhost:8787" }));
vi.mock("@/lib/pxpipe/loader.js", () => ({ getTransform: vi.fn(async () => null) }));
vi.mock("@/lib/pxpipe/events.js", () => ({ appendPxpipeEvent: vi.fn() }));
vi.mock("engine/index.js", () => ({}));
// The real gateway recorder is used so the trace attribution it performs is
// exercised; only the persistence primitives underneath it are stubbed.
vi.mock("@/lib/db/index.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
}));

const { handleChat } = await import("../../src/server/inference/handlers/chat.js");
const traceStore = await import("@/server/quickPanel/routingTrace.js");

const BASE_SETTINGS = {
  autoRetry: { enabled: false, maxRetries: 0, accountRetries: 0 },
  requireApiKey: false,
};

function makeRequest(payload: Record<string, unknown>) {
  return new Request("http://localhost:20128/v1/chat/completions", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
}

function credentials(connectionId: string, connectionName: string) {
  return { connectionId, connectionName, accessToken: "tok", providerSpecificData: {} };
}

function successWithUsage(usage: { prompt_tokens: number; completion_tokens: number }) {
  return async ({ requestRecorder }: any) => {
    await requestRecorder.saveRequestUsage({
      provider: "openai",
      model: "gpt-5.5",
      tokens: usage,
      timestamp: new Date().toISOString(),
    });
    return { success: true, response: new Response("ok", { status: 200 }) };
  };
}

function failure(status: number) {
  return async () => ({ success: false, status, error: "upstream failure", response: new Response("no", { status }) });
}

beforeEach(() => {
  traceStore.__test__.reset();
  chatCoreMock.mockReset();
  settingsMock.mockReset();
  settingsMock.mockResolvedValue(BASE_SETTINGS);
  credentialsMock.mockReset();
  comboModelsMock.mockReset();
  comboModelsMock.mockResolvedValue(null);
  modelInfoMock.mockReset();
  modelInfoMock.mockResolvedValue({ provider: "openai", model: "gpt-5.5" });
});

describe("routing trace wiring — account fallback", () => {
  it("records each real account attempt in order and one final success", async () => {
    credentialsMock
      .mockResolvedValueOnce(credentials("conn-1", "work@example.org"))
      .mockResolvedValueOnce(credentials("conn-2", "backup@example.org"));
    chatCoreMock
      .mockImplementationOnce(failure(429))
      .mockImplementationOnce(successWithUsage({ prompt_tokens: 100, completion_tokens: 20 }));

    const response = await handleChat(makeRequest({ model: "openai/gpt-5.5", messages: [{ role: "user", content: "hi" }] }));
    expect(response.status).toBe(200);

    const [trace] = traceStore.getRoutingTraces(traceStore.__test__.requestIds());
    expect(trace).toBeDefined();
    expect(trace.attempts.map((a) => a.outcome)).toEqual(["rate_limited", "success"]);
    expect(trace.attempts.map((a) => a.account)).toEqual(["w***@example.org", "b***@example.org"]);
    expect(trace.attempts.map((a) => a.index)).toEqual([1, 2]);
    expect(trace.finalStatus).toBe("success");
    expect(trace.fallbackCount).toBe(1);
    expect(trace.availableTokens).toBe(120);
  });

  it("keeps a zero-token failed request with both attempts and an error result", async () => {
    credentialsMock
      .mockResolvedValueOnce(credentials("conn-1", "work@example.org"))
      .mockResolvedValueOnce(credentials("conn-2", "backup@example.org"))
      .mockResolvedValueOnce({ allRateLimited: true, lastError: "rate limited", retryAfterHuman: "1m" });
    chatCoreMock.mockImplementation(failure(429));

    const response = await handleChat(makeRequest({ model: "openai/gpt-5.5", messages: [] }));
    expect(response.status).toBeGreaterThanOrEqual(400);

    const [trace] = traceStore.getRoutingTraces(traceStore.__test__.requestIds());
    expect(trace.attempts).toHaveLength(2);
    expect(trace.attempts.every((a) => a.totalTokens === 0)).toBe(true);
    expect(trace.finalStatus).toBe("error");
    expect(trace.availableTokens).toBe(0);
  });

  it("records the same account again when an account-level retry happens", async () => {
    settingsMock.mockResolvedValue({
      autoRetry: { enabled: true, intervalSeconds: 0.001, maxRetries: 0, accountRetries: 1, backoff: false },
      requireApiKey: false,
    });
    credentialsMock
      .mockResolvedValueOnce(credentials("conn-1", "work@example.org"))
      .mockResolvedValueOnce({ allRateLimited: true, lastError: "rate limited", retryAfterHuman: "1m" });
    chatCoreMock
      .mockImplementationOnce(failure(429))
      .mockImplementationOnce(successWithUsage({ prompt_tokens: 5, completion_tokens: 1 }));

    const response = await handleChat(makeRequest({ model: "openai/gpt-5.5", messages: [] }));
    expect(response.status).toBe(200);

    const [trace] = traceStore.getRoutingTraces(traceStore.__test__.requestIds());
    expect(trace.attempts.map((a) => a.outcome)).toEqual(["rate_limited", "success"]);
    expect(trace.attempts.map((a) => a.account)).toEqual(["w***@example.org", "w***@example.org"]);
  });
});

describe("routing trace wiring — model fallback and concurrency", () => {
  it("records the model fallback of a combo as further attempts of one request", async () => {
    comboModelsMock.mockResolvedValue(["openai/gpt-5.5", "anthropic/claude-opus"]);
    modelInfoMock.mockImplementation(async (name: string) => (
      name === "anthropic/claude-opus"
        ? { provider: "anthropic", model: "claude-opus" }
        : { provider: "openai", model: "gpt-5.5" }
    ));
    credentialsMock
      .mockResolvedValueOnce(credentials("conn-1", "work@example.org"))
      // The first combo member runs out of accounts, so the next member is tried.
      .mockResolvedValueOnce({ allRateLimited: true, lastError: "rate limited", retryAfterHuman: "1m" })
      .mockResolvedValueOnce(credentials("conn-1", "work@example.org"));
    chatCoreMock
      .mockImplementationOnce(failure(503))
      .mockImplementationOnce(successWithUsage({ prompt_tokens: 8000, completion_tokens: 200 }));

    const response = await handleChat(makeRequest({ model: "code", messages: [] }));
    expect(response.status).toBe(200);

    const [trace] = traceStore.getRoutingTraces(traceStore.__test__.requestIds());
    expect(trace.attempts.map((a) => a.model)).toEqual(["gpt-5.5", "claude-opus"]);
    expect(trace.attempts.map((a) => a.provider)).toEqual(["openai", "anthropic"]);
    expect(trace.fallbackCount).toBe(1);
    expect(trace.finalStatus).toBe("success");
    expect(trace.availableTokens).toBe(8200);
  });

  it("keeps two concurrent requests in separate traces", async () => {
    credentialsMock.mockImplementation(async () => credentials("conn-1", "work@example.org"));
    let release: (() => void) | null = null;
    const gate = new Promise<void>((resolve) => { release = resolve; });

    chatCoreMock
      .mockImplementationOnce(async ({ requestRecorder }: any) => {
        await gate;
        await requestRecorder.saveRequestUsage({
          provider: "openai",
          model: "gpt-5.5",
          tokens: { prompt_tokens: 11, completion_tokens: 1 },
          timestamp: new Date().toISOString(),
        });
        return { success: true, response: new Response("a", { status: 200 }) };
      })
      .mockImplementationOnce(failure(429))
      .mockImplementationOnce(successWithUsage({ prompt_tokens: 22, completion_tokens: 2 }));

    const slow = handleChat(makeRequest({ model: "openai/gpt-5.5", messages: [{ role: "user", content: "slow" }] }));
    const fast = handleChat(makeRequest({ model: "openai/gpt-5.5", messages: [{ role: "user", content: "fast" }] }));
    release!();

    const [slowResponse, fastResponse] = await Promise.all([slow, fast]);
    expect(slowResponse.status).toBe(200);
    expect(fastResponse.status).toBe(200);

    const traces = traceStore.getRoutingTraces(traceStore.__test__.requestIds());
    expect(traces).toHaveLength(2);
    const totals = traces.map((t) => t.attempts.reduce((sum, a) => sum + a.totalTokens, 0)).sort((a, b) => a - b);
    expect(totals).toEqual([12, 24]);
    expect(traces.every((t) => t.finalStatus === "success")).toBe(true);
  });

  it("starts a new request-level retry inside the same trace", async () => {
    settingsMock.mockResolvedValue({
      autoRetry: { enabled: true, intervalSeconds: 0.001, maxRetries: 2, backoff: false, accountRetries: 0 },
      requireApiKey: false,
    });
    credentialsMock.mockImplementation(async () => credentials("conn-1", "work@example.org"));
    chatCoreMock
      .mockImplementationOnce(failure(429))
      .mockImplementationOnce(successWithUsage({ prompt_tokens: 3, completion_tokens: 1 }));

    const response = await handleChat(makeRequest({ model: "openai/gpt-5.5", messages: [] }));
    expect(response.status).toBe(200);

    const traces = traceStore.getRoutingTraces(traceStore.__test__.requestIds());
    expect(traces).toHaveLength(1);
    expect(traces[0].attempts.map((a) => a.outcome)).toEqual(["rate_limited", "success"]);
  });
});

describe("routing trace wiring — sanitized payload", () => {
  it("finalizes the trace as an error when the routing core throws", async () => {
    credentialsMock.mockResolvedValueOnce(credentials("conn-1", "work@example.org"));
    chatCoreMock.mockRejectedValue(new Error("BOOM"));

    await expect(handleChat(makeRequest({ model: "openai/gpt-5.5", messages: [] }))).rejects.toThrow("BOOM");

    const traces = traceStore.getRoutingTraces(traceStore.__test__.requestIds());
    expect(traces).toHaveLength(1);
    expect(traces[0].finalStatus).toBe("error");
    expect(traces[0].attempts).toHaveLength(1);
  });

  it("stores no credential, body or raw error text", async () => {
    credentialsMock
      .mockResolvedValueOnce(credentials("conn-1", "work@example.org"))
      .mockResolvedValueOnce({ allRateLimited: true, lastError: "TOP_SECRET_RAW_ERROR", retryAfterHuman: "1m" });
    chatCoreMock.mockImplementation(async () => ({
      success: false,
      status: 429,
      error: "TOP_SECRET_RAW_ERROR",
      response: new Response("TOP_SECRET_RAW_ERROR", { status: 429 }),
    }));

    await handleChat(makeRequest({ model: "openai/gpt-5.5", messages: [{ role: "user", content: "TOP_SECRET_BODY" }] }));

    const [trace] = traceStore.getRoutingTraces(traceStore.__test__.requestIds());
    const serialized = JSON.stringify(trace);
    expect(serialized).not.toContain("TOP_SECRET");
    expect(serialized).not.toContain("tok");
  });

  it("records no trace when the request fails before any attempt", async () => {
    settingsMock.mockResolvedValue({ ...BASE_SETTINGS, requireApiKey: true });
    const response = await handleChat(makeRequest({ model: "openai/gpt-5.5", messages: [] }));
    expect(response.status).toBe(401);
    expect(traceStore.getRoutingTraces(traceStore.__test__.requestIds())).toHaveLength(0);
  });

  it("links the request detail row to its trace without writing to disk", async () => {
    credentialsMock.mockResolvedValueOnce(credentials("conn-1", "work@example.org"));
    chatCoreMock.mockImplementation(async ({ requestRecorder }: any) => {
      await requestRecorder.saveRequestDetail({ id: "detail-abc", provider: "openai", model: "gpt-5.5" });
      return { success: true, response: new Response("ok", { status: 200 }) };
    });

    await handleChat(makeRequest({ model: "openai/gpt-5.5", messages: [] }));

    expect(traceStore.getRoutingTraceIdForDetail("detail-abc")).toBe(traceStore.__test__.requestIds()[0]);
    expect(traceStore.getRoutingTraceIdForDetail("detail-unknown")).toBeNull();
  });
});
