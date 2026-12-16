import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getApiKeys: vi.fn(),
  getConsistentMachineId: vi.fn(),
  getProviderConnectionById: vi.fn(),
  getProviderConnections: vi.fn(),
  updateProviderConnection: vi.fn(),
  getSettings: vi.fn(),
  getProviderCredentials: vi.fn(),
  handleChatCore: vi.fn(),
  handleEmbeddingsCore: vi.fn(),
  handleImageGenerationCore: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
  testProxyUrl: vi.fn(async () => ({ ok: true })),
  getModelInfo: vi.fn(),
  getComboModels: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getApiKeys: mocks.getApiKeys,
  getProviderConnectionById: mocks.getProviderConnectionById,
  getProviderConnections: mocks.getProviderConnections,
  updateProviderConnection: mocks.updateProviderConnection,
  getSettings: mocks.getSettings,
  getProxyPools: vi.fn(async () => []),
  validateApiKey: vi.fn(async () => true),
}));

vi.mock("@/models", () => ({
  getProviderNodeById: vi.fn(),
  getProviderConnectionById: mocks.getProviderConnectionById,
}));

vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: mocks.getConsistentMachineId,
}));

vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardAuthToken: vi.fn(async () => false),
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
  pickProxyPoolId: vi.fn(() => null),
}));

vi.mock("@/lib/network/proxyTest", () => ({
  testProxyUrl: mocks.testProxyUrl,
}));

vi.mock("@/server/inference/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_p: string, c: unknown) => c,
  updateProviderCredentials: vi.fn(async () => {}),
}));

vi.mock("@/server/inference/services/antigravityQuota.js", () => ({
  handleAntigravityQuotaError: vi.fn(async () => null),
  clearAntigravityStrikes: vi.fn(),
  getAntigravityQuotaCache: vi.fn(() => null),
  getAntigravityModelQuota: vi.fn(() => null),
}));

vi.mock("@/server/inference/services/model.js", () => ({
  getModelInfo: mocks.getModelInfo,
  getComboModels: mocks.getComboModels,
}));

vi.mock("@/server/inference/services/keyAccess.js", () => ({
  getKeyAccessContext: vi.fn(async () => null),
  enforceKeyAccess: vi.fn(async () => null),
  enforceKeyAccessResolved: vi.fn(async () => null),
  filterAdapterModels: vi.fn(async (_ctx: unknown, models: unknown) => models),
}));

vi.mock("engine/handlers/chatCore.js", () => ({
  handleChatCore: mocks.handleChatCore,
}));

vi.mock("engine/handlers/embeddingsCore.js", () => ({
  handleEmbeddingsCore: mocks.handleEmbeddingsCore,
}));

vi.mock("engine/handlers/imageGenerationCore.js", () => ({
  handleImageGenerationCore: mocks.handleImageGenerationCore,
}));

vi.mock("engine/services/projectId.js", () => ({
  getProjectIdForConnection: vi.fn(async () => null),
}));

vi.mock("engine/utils/bypassHandler.js", () => ({
  handleBypassRequest: vi.fn(() => null),
}));

vi.mock("@/lib/headroom/detect", () => ({
  DEFAULT_HEADROOM_URL: "http://localhost:8787",
}));

vi.mock("@/lib/pxpipe/loader.js", () => ({
  getTransform: vi.fn(async () => null),
}));

vi.mock("@/lib/pxpipe/events.js", () => ({
  appendPxpipeEvent: vi.fn(),
}));

vi.mock("@/lib/dlp/index.js", () => ({
  applyRequestRedaction: vi.fn(async (body: unknown) => ({ body, blocked: false })),
  blockedResponse: vi.fn(),
  logDlpOutcome: vi.fn(),
}));

vi.mock("@/lib/usageDb.js", () => ({
  saveRequestUsage: vi.fn(async () => {}),
}));

vi.mock("engine/index.js", () => ({}));

import { DefaultExecutor } from "../../engine/executors/default.js";
import { PROVIDERS } from "../../engine/config/providers.js";
import { getEmbeddingAdapter } from "../../engine/handlers/embeddingProviders/index.js";
import { getImageAdapter } from "../../engine/handlers/imageProviders/index.js";
import { PI_USER_AGENT } from "../../engine/utils/clientIdentity.js";
import { detectAgentClientId } from "../../engine/utils/clientDetector.js";
import { pingModelByKind } from "../../src/server/routes/api/models/test/ping.js";
import { handleChat } from "../../src/server/inference/handlers/chat.js";
import { handleEmbeddings } from "../../src/server/inference/handlers/embeddings.js";
import { handleImageGeneration } from "../../src/server/inference/handlers/imageGeneration.js";
import { testSingleConnection } from "../../src/server/routes/api/providers/[id]/test/testUtils.js";
import { POST as validateProvider } from "../../src/server/routes/api/providers/validate/route.js";
import { GET as listProviderModels } from "../../src/server/routes/api/providers/[id]/models/route.js";
import { markAccountUnavailable } from "../../src/server/inference/services/auth.js";

const originalFetch = global.fetch;

describe("XingchiAPI Pi identity for connectivity tests & original-client forwarding", () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    mocks.getApiKeys.mockResolvedValue([{ key: "sk-local-gateway", isActive: true }]);
    mocks.getConsistentMachineId.mockResolvedValue("machine-cli-secret");
    mocks.getSettings.mockResolvedValue({ requireApiKey: false, autoRetry: { enabled: false } });
    mocks.getComboModels.mockResolvedValue(null);
    mocks.getModelInfo.mockResolvedValue({ provider: "xingchiapi", model: "gpt-6.1-sol" });
    mocks.getProviderConnections.mockResolvedValue([
      {
        id: "conn-xingchi-1",
        provider: "xingchiapi",
        authType: "apikey",
        apiKey: "sk-xingchi-real",
        name: "weilius's key",
        isActive: true,
        priority: 1,
        providerSpecificData: {},
      },
    ]);
    mocks.updateProviderConnection.mockResolvedValue({});
    mocks.handleChatCore.mockResolvedValue({
      success: true,
      response: new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 }),
    });
    mocks.handleEmbeddingsCore.mockResolvedValue({
      success: true,
      usage: null,
      response: new Response(JSON.stringify({ data: [{ embedding: [0.1] }] }), { status: 200 }),
    });
    mocks.handleImageGenerationCore.mockResolvedValue({
      success: true,
      response: new Response(JSON.stringify({ data: [{ b64_json: "abc" }] }), { status: 200 }),
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    global.fetch = originalFetch;
  });

  describe("upstream header forwarding for xingchiapi", () => {
    it("recognizes PI_USER_AGENT as pi in clientDetector", () => {
      expect(detectAgentClientId({ "user-agent": PI_USER_AGENT }, {})).toBe("pi");
    });

    it("forwards safe client identity headers across all xingchiapi transports without forging Pi by default", () => {
      const executor = new DefaultExecutor("xingchiapi");
      const transports = (PROVIDERS as any).xingchiapi.transports;

      for (const runtimeTransport of transports) {
        const forwarded = executor.buildHeaders(
          {
            apiKey: "sk-xingchi",
            runtimeTransport,
            rawHeaders: {
              "user-agent": "claude-cli/2.1.0 (external, cli)",
              "x-title": "Claude Code",
              "x-client-name": "claude-code",
              cookie: "secret=1",
              host: "127.0.0.1:20128",
              "x-orlaya-cli-token": "machine-cli-secret",
              "x-orlaya-connectivity-test": "1",
            },
          },
          true,
          runtimeTransport.baseUrl,
          "gpt-6.1-sol",
        );

        expect(forwarded["User-Agent"]).toBe("claude-cli/2.1.0 (external, cli)");
        expect(forwarded["X-Title"]).toBe("Claude Code");
        expect(forwarded["X-Client-Name"]).toBe("claude-code");
        expect(forwarded.cookie).toBeUndefined();
        expect(forwarded.host).toBeUndefined();
        expect(forwarded["x-orlaya-cli-token"]).toBeUndefined();
        expect(forwarded["x-orlaya-connectivity-test"]).toBeUndefined();
      }

      // Default transport (no runtimeTransport) uses Responses API and preserves headers without forging Pi
      expect(executor.buildUrl("gpt-6.1-sol", false)).toBe("https://api.xingchiapi.com/v1/responses");
      const bare = executor.buildHeaders({ apiKey: "sk-xingchi" }, false, undefined, "gpt-6.1-sol");
      expect(bare["User-Agent"]).toBeUndefined();
      expect(bare.Accept).toBeUndefined();

      // When request translation flips body.stream to true, Accept advertises SSE even if client requested JSON
      const translatedStreamHeaders = executor.buildHeaders(
        { apiKey: "sk-xingchi" },
        false,
        undefined,
        "gpt-6.1-sol",
        { model: "gpt-6.1-sol", input: [], stream: true },
      );
      expect(translatedStreamHeaders.Accept).toBe("text/event-stream");
    });

    it("forwards safe client identity headers in xingchiapi embedding and image adapters", () => {
      const embeddingAdapter = getEmbeddingAdapter("xingchiapi");
      const imageAdapter = getImageAdapter("xingchiapi");

      const embHeaders = embeddingAdapter.buildHeaders({
        apiKey: "sk-xingchi",
        rawHeaders: { "user-agent": PI_USER_AGENT, cookie: "bad=1" },
      });
      expect(embHeaders["User-Agent"]).toBe(PI_USER_AGENT);
      expect(embHeaders.cookie).toBeUndefined();

      const imgHeaders = imageAdapter.buildHeaders({
        apiKey: "sk-xingchi",
        rawHeaders: { "user-agent": "codex_cli_rs/0.118.0", host: "localhost" },
      });
      expect(imgHeaders["User-Agent"]).toBe("codex_cli_rs/0.118.0");
      expect(imgHeaders.host).toBeUndefined();
    });
  });

  describe("pingModelByKind connectivity probe", () => {
    it("identifies Orlaya as Pi on xingchiapi chat and /v1/responses fallback tests", async () => {
      fetchMock
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ error: { code: "chat_completions_disabled", message: "Use /v1/responses" } }),
            { status: 400, headers: { "Content-Type": "application/json" } },
          ),
        )
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({ output_text: "ok" }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );

      const res = await pingModelByKind("xingchi/gpt-6.1-sol", "llm", "http://127.0.0.1:20128");

      expect(res.ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(String(fetchMock.mock.calls[0][0])).toContain("/api/v1/chat/completions");
      expect(String(fetchMock.mock.calls[1][0])).toContain("/api/v1/responses");
      expect(fetchMock.mock.calls[0][1].headers["User-Agent"]).toBe(PI_USER_AGENT);
      expect(fetchMock.mock.calls[0][1].headers["x-orlaya-connectivity-test"]).toBe("1");
      expect(fetchMock.mock.calls[1][1].headers["User-Agent"]).toBe(PI_USER_AGENT);
      expect(fetchMock.mock.calls[1][1].headers["x-orlaya-connectivity-test"]).toBe("1");
    });

    it("identifies Orlaya as Pi on xingchiapi embedding and image tests, but leaves other providers untouched", async () => {
      fetchMock
        .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ embedding: [0.1] }] }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ b64_json: "abc" }] }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 }));

      await pingModelByKind("xingchiapi/text-embedding-3-small", "embedding", "http://127.0.0.1:20128");
      await pingModelByKind("星驰/gpt-image-1", "image", "http://127.0.0.1:20128");
      await pingModelByKind("openai/gpt-4o", "llm", "http://127.0.0.1:20128");

      expect(fetchMock.mock.calls[0][1].headers["User-Agent"]).toBe(PI_USER_AGENT);
      expect(fetchMock.mock.calls[1][1].headers["User-Agent"]).toBe(PI_USER_AGENT);
      expect(fetchMock.mock.calls[2][1].headers["User-Agent"]).toBeUndefined();
    });
  });

  describe("gateway handler distinction between connectivity test and routed client traffic", () => {
    it("injects Pi User-Agent for trusted connectivity tests targeting xingchiapi (e.g. via model alias)", async () => {
      const req = new Request("http://127.0.0.1:20128/api/v1/responses", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-orlaya-cli-token": "machine-cli-secret",
          "x-orlaya-connectivity-test": "1",
        },
        body: JSON.stringify({ model: "my-gpt-alias", input: "hi" }),
      });

      const res = await handleChat(req);
      expect(res.status).toBe(200);
      expect(mocks.handleChatCore).toHaveBeenCalledTimes(1);
      const callArg = mocks.handleChatCore.mock.calls[0][0];
      expect(callArg.userAgent).toBe(PI_USER_AGENT);
      expect(callArg.clientRawRequest.headers["user-agent"]).toBe(PI_USER_AGENT);
    });

    it("preserves original client User-Agent for routed traffic and rejects forged connectivity test headers", async () => {
      const realClientReq = new Request("http://127.0.0.1:20128/v1/responses", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "codex_cli_rs/0.118.0",
          // Forged marker without valid CLI token must be ignored
          "x-orlaya-connectivity-test": "1",
          "x-orlaya-cli-token": "forged-token",
        },
        body: JSON.stringify({ model: "xingchi/gpt-6.1-sol", input: "hi" }),
      });

      await handleChat(realClientReq);
      const callArg1 = mocks.handleChatCore.mock.calls[0][0];
      expect(callArg1.userAgent).toBe("codex_cli_rs/0.118.0");
      expect(callArg1.clientRawRequest.headers["user-agent"]).toBe("codex_cli_rs/0.118.0");

      const curlReq = new Request("http://127.0.0.1:20128/v1/chat/completions", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "curl/8.7.1",
        },
        body: JSON.stringify({ model: "xingchi/gpt-6.1-sol", messages: [{ role: "user", content: "hi" }] }),
      });

      await handleChat(curlReq);
      const callArg2 = mocks.handleChatCore.mock.calls[1][0];
      expect(callArg2.userAgent).toBe("curl/8.7.1");
      expect(callArg2.clientRawRequest.headers["user-agent"]).toBe("curl/8.7.1");
    });

    it("passes original vs Pi rawHeaders cleanly to embeddings and image handlers", async () => {
      mocks.getModelInfo.mockResolvedValue({ provider: "xingchiapi", model: "text-embedding-3-small" });
      await handleEmbeddings(new Request("http://127.0.0.1:20128/v1/embeddings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "opencode/1.18.31",
        },
        body: JSON.stringify({ model: "xingchi/text-embedding-3-small", input: "test" }),
      }));
      expect(mocks.handleEmbeddingsCore.mock.calls[0][0].credentials.rawHeaders["user-agent"]).toBe("opencode/1.18.31");

      await handleEmbeddings(new Request("http://127.0.0.1:20128/api/v1/embeddings", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-orlaya-cli-token": "machine-cli-secret",
          "x-orlaya-connectivity-test": "1",
        },
        body: JSON.stringify({ model: "xingchi/text-embedding-3-small", input: "test" }),
      }));
      expect(mocks.handleEmbeddingsCore.mock.calls[1][0].credentials.rawHeaders["user-agent"]).toBe(PI_USER_AGENT);

      mocks.getModelInfo.mockResolvedValue({ provider: "xingchiapi", model: "gpt-image-1" });
      await handleImageGeneration(new Request("http://127.0.0.1:20128/v1/images/generations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "User-Agent": "claude-cli/2.1.0",
        },
        body: JSON.stringify({ model: "xingchi/gpt-image-1", prompt: "cat" }),
      }));
      expect(mocks.handleImageGenerationCore.mock.calls[0][0].credentials.rawHeaders["user-agent"]).toBe("claude-cli/2.1.0");

      await handleImageGeneration(new Request("http://127.0.0.1:20128/api/v1/images/generations", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-orlaya-cli-token": "machine-cli-secret",
          "x-orlaya-connectivity-test": "1",
        },
        body: JSON.stringify({ model: "xingchi/gpt-image-1", prompt: "cat" }),
      }));
      expect(mocks.handleImageGenerationCore.mock.calls[1][0].credentials.rawHeaders["user-agent"]).toBe(PI_USER_AGENT);
    });
  });

  describe("connection test, API key validation, model listing & cooldown guard", () => {
    it("sends Pi User-Agent when testing a xingchiapi API key connection", async () => {
      mocks.getProviderConnectionById.mockResolvedValue({
        id: "conn-xingchi-1",
        provider: "xingchiapi",
        authType: "apikey",
        apiKey: "sk-xingchi-real",
        providerSpecificData: {},
      });
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }));

      const res = await testSingleConnection(
        "conn-xingchi-1",
        new Request("http://localhost/api/providers/conn-xingchi-1/test", { method: "POST" }),
      );

      expect(res.valid).toBe(true);
      expect(fetchMock).toHaveBeenCalledWith(
        "https://api.xingchiapi.com/v1/models",
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: "Bearer sk-xingchi-real",
            "User-Agent": PI_USER_AGENT,
          }),
        }),
      );
    });

    it("sends Pi User-Agent when validating a xingchiapi key or fetching live models", async () => {
      fetchMock
        .mockResolvedValueOnce(new Response(JSON.stringify({ data: [] }), { status: 200 }))
        .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: "gpt-6.1-sol" }] }), { status: 200 }));

      const valRes = await validateProvider(
        new Request("http://localhost/api/providers/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider: "xingchiapi", apiKey: "sk-xingchi-real" }),
        }),
      );
      expect((await valRes.json()).valid).toBe(true);
      expect(fetchMock.mock.calls[0][1].headers["User-Agent"]).toBe(PI_USER_AGENT);

      mocks.getProviderConnectionById.mockResolvedValue({
        id: "conn-xingchi-1",
        provider: "xingchiapi",
        authType: "apikey",
        apiKey: "sk-xingchi-real",
        providerSpecificData: {},
      });
      const modelsRes = await listProviderModels(
        new Request("http://localhost/api/providers/conn-xingchi-1/models"),
        { params: Promise.resolve({ id: "conn-xingchi-1" }) },
      );
      expect(modelsRes.status).toBe(200);
      expect(fetchMock.mock.calls[1][1].headers["User-Agent"]).toBe(PI_USER_AGENT);
    });

    it("does not lock the xingchiapi connection on 403 client_not_allowed", async () => {
      const outcome = await markAccountUnavailable(
        "conn-xingchi-1",
        403,
        '{"error":{"code":"client_not_allowed","message":"本站仅支持编程客户端使用"}}',
        "xingchiapi",
        "gpt-6.1-sol",
      );

      expect(outcome).toEqual({ shouldFallback: false, cooldownMs: 0 });
      expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
    });
  });
});
