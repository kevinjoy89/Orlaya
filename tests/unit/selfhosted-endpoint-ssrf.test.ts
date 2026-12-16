import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// 自建节点类的 TTS/embeddings/image 端点都来自存储的连接记录
// （providerSpecificData.baseUrl 或 credentials.baseUrl），必须走同一 SSRF 判定

const { fetchMock, credsMock, localFlag, coreMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  credsMock: vi.fn(),
  localFlag: { value: false },
  coreMock: vi.fn(),
}));

vi.mock("@/server/nodeUrlGuard.js", async () => {
  const { assertPublicUrl } = await import("../../engine/utils/ssrfGuard.js");
  return {
    isNodeUrlAllowed: (request: unknown, url: string) => {
      if (!url) return true;
      if (!request) return false;
      if (localFlag.value) return true;
      try {
        assertPublicUrl(url);
        return true;
      } catch {
        return false;
      }
    },
  };
});

vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(async () => ({ requireApiKey: false })),
}));
vi.mock("@/lib/dlp/index.js", () => ({
  applyRequestRedaction: vi.fn(async (body: unknown) => ({ body })),
  blockedResponse: vi.fn(),
  logDlpOutcome: vi.fn(),
}));
vi.mock("../services/model.js", () => ({}));
vi.mock("../../src/server/inference/services/model.js", () => ({
  getModelInfo: vi.fn(async () => ({ provider: "selfhosted-tts", model: "kokoro" })),
  getComboModels: vi.fn(async () => null),
}));
vi.mock("../../src/server/inference/services/keyAccess.js", () => ({
  getKeyAccessContext: vi.fn(async () => ({})),
  enforceKeyAccessResolved: vi.fn(async () => null),
  enforceKeyAccess: vi.fn(async () => null),
}));
vi.mock("../../src/server/inference/services/auth.js", () => ({
  getProviderCredentials: credsMock,
  markAccountUnavailable: vi.fn(async () => ({ shouldFallback: false })),
  clearAccountError: vi.fn(),
  extractApiKey: vi.fn(() => "k"),
  isValidApiKey: vi.fn(async () => true),
}));
vi.mock("../../src/server/inference/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: vi.fn(async (_p: string, c: unknown) => c),
  updateProviderCredentials: vi.fn(),
}));
vi.mock("@/lib/usageDb.js", () => ({ saveRequestUsage: vi.fn() }));
vi.mock("engine/services/combo.js", () => ({ handleComboChat: vi.fn() }));
vi.mock("engine/handlers/ttsCore.js", () => ({ handleTtsCore: coreMock }));
vi.mock("engine/handlers/embeddingsCore.js", () => ({ handleEmbeddingsCore: coreMock }));
vi.mock("engine/handlers/imageGenerationCore.js", () => ({
  handleImageGenerationCore: coreMock,
}));

const { handleTts } = await import("../../src/server/inference/handlers/tts.js");
const { handleEmbeddings } = await import("../../src/server/inference/handlers/embeddings.js");
const { handleImageGeneration } = await import(
  "../../src/server/inference/handlers/imageGeneration.js"
);

function post(path: string, body: Record<string, unknown>) {
  return new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  credsMock.mockReset();
  coreMock.mockReset();
  localFlag.value = false;
  coreMock.mockResolvedValue({ success: true, response: new Response("{}", { status: 200 }) });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("self-hosted baseUrl is SSRF-guarded on TTS / embeddings / image", () => {
  it("rejects a private providerSpecificData.baseUrl for TTS", async () => {
    credsMock.mockResolvedValue({
      connectionId: "c1",
      providerSpecificData: { baseUrl: "http://169.254.169.254" },
    });

    const res = await handleTts(post("/v1/audio/speech", { model: "x", input: "hi" }));

    expect(res.status).toBe(400);
    expect(coreMock).not.toHaveBeenCalled();
  });

  it("rejects a private bare credentials.baseUrl for TTS", async () => {
    credsMock.mockResolvedValue({ connectionId: "c1", baseUrl: "http://10.0.0.5:8880" });

    const res = await handleTts(post("/v1/audio/speech", { model: "x", input: "hi" }));

    expect(res.status).toBe(400);
    expect(coreMock).not.toHaveBeenCalled();
  });

  it("rejects a private providerSpecificData.baseUrl for embeddings", async () => {
    credsMock.mockResolvedValue({
      connectionId: "c1",
      providerSpecificData: { baseUrl: "http://192.168.1.9/v1" },
    });

    const res = await handleEmbeddings(
      post("/v1/embeddings", { model: "x", input: "hi" })
    );

    expect(res.status).toBe(400);
    expect(coreMock).not.toHaveBeenCalled();
  });

  it("rejects a private providerSpecificData.baseUrl for image generation", async () => {
    credsMock.mockResolvedValue({
      connectionId: "c1",
      providerSpecificData: { baseUrl: "http://127.0.0.1:7860" },
    });

    const res = await handleImageGeneration(
      post("/v1/images/generations", { model: "x", prompt: "cat" })
    );

    expect(res.status).toBe(400);
    expect(coreMock).not.toHaveBeenCalled();
  });

  it("keeps a local self-hosted endpoint working for the local host", async () => {
    localFlag.value = true;
    credsMock.mockResolvedValue({
      connectionId: "c1",
      providerSpecificData: { baseUrl: "http://127.0.0.1:8880" },
    });

    const res = await handleTts(post("/v1/audio/speech", { model: "x", input: "hi" }));

    expect(res.status).toBe(200);
    expect(coreMock).toHaveBeenCalled();
  });
});
