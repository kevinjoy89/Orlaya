import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// 远程会话不得通过存储的节点 baseUrl 让网关访问内网目标；本机会话仍可验证自建节点

const { fetchMock, nodeMock, localFlag, providerKind } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  nodeMock: vi.fn(async () => null as any),
  localFlag: { value: false },
  providerKind: { value: "openai" as "openai" | "anthropic" | "none" },
}));

vi.mock("@/dashboardGuard", () => ({ isLocalRequest: () => localFlag.value }));
vi.mock("@/models", () => ({ getProviderNodeById: nodeMock }));
vi.mock("@/lib/providerNormalization", () => ({
  normalizeProviderId: (p: string) => p,
}));
vi.mock("engine/config/providers.js", () => ({
  resolveOllamaLocalHost: (creds: any) =>
    creds?.providerSpecificData?.baseUrl || "http://127.0.0.1:11434",
  resolveXiaomiTokenplanBaseUrl: () => "https://tokenplan.example",
  PROVIDERS: {},
}));
vi.mock("engine/config/providerModels.js", () => ({
  getDefaultModel: vi.fn(() => "test-model"),
}));
vi.mock("engine/translator/request/openai-to-commandcode.js", () => ({
  openaiToCommandCodeRequest: vi.fn(() => ({})),
}));
vi.mock("engine/services/qoderModels.js", () => ({
  resolveQoderCredentials: vi.fn(),
  resolveQoderModels: vi.fn(),
}));
vi.mock("engine/executors/bedrock.js", () => ({
  probeBedrockCredentials: vi.fn(async () => ({ valid: false })),
}));
vi.mock("engine/services/nous.js", () => ({
  createNousApiKeyProbe: vi.fn(() => ({ url: "https://nous.example", options: {} })),
  getNousApiKeyValidationError: vi.fn(() => "bad"),
  isNousApiKeyAccepted: vi.fn(() => false),
}));
vi.mock("@/shared/constants/providers", () => ({
  isOpenAICompatibleProvider: () => providerKind.value === "openai",
  isAnthropicCompatibleProvider: () => providerKind.value === "anthropic",
  isCustomEmbeddingProvider: () => false,
  isWebCookieProvider: {},
  AI_PROVIDERS: {},
}));

const { POST } = await import("../../src/server/routes/api/providers/validate/route.js");

function makeRequest(
  provider = "openai-compatible-node",
  providerSpecificData?: Record<string, unknown>,
) {
  return new Request("http://localhost/api/providers/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, apiKey: "k", providerSpecificData }),
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
  nodeMock.mockReset();
  localFlag.value = false;
  providerKind.value = "openai";
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("providers/validate: stored node URLs are SSRF-guarded", () => {
  it("rejects a private node URL for a remote caller", async () => {
    nodeMock.mockResolvedValue({ id: "n1", baseUrl: "http://169.254.169.254/latest" });

    const res = await POST(makeRequest());
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("URL not allowed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows a public node URL for a remote caller", async () => {
    nodeMock.mockResolvedValue({ id: "n1", baseUrl: "https://api.example.com/v1" });

    const res = await POST(makeRequest());
    await res.json();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.example.com/v1/models");
  });

  it("keeps a private node URL reachable from the local host", async () => {
    localFlag.value = true;
    nodeMock.mockResolvedValue({ id: "n1", baseUrl: "http://127.0.0.1:11434/v1" });

    await POST(makeRequest());
    await Promise.resolve();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:11434/v1/models");
  });

  it("rejects a private node URL on the anthropic-compatible branch", async () => {
    providerKind.value = "anthropic";
    nodeMock.mockResolvedValue({ id: "n2", baseUrl: "http://10.0.0.5:8080" });

    const res = await POST(makeRequest("anthropic-compatible-node"));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("URL not allowed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("allows a public node URL on the anthropic-compatible branch", async () => {
    providerKind.value = "anthropic";
    nodeMock.mockResolvedValue({ id: "n2", baseUrl: "https://api.anthropic-proxy.example" });

    await POST(makeRequest("anthropic-compatible-node"));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.anthropic-proxy.example/v1/messages");
  });

  // ollama-local / xiaomi-tokenplan 的端点由请求体 providerSpecificData 派生
  it("rejects an internal ollama-local host from the request body", async () => {
    providerKind.value = "none";
    const res = await POST(
      makeRequest("ollama-local", { baseUrl: "http://169.254.169.254" }),
    );
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("URL not allowed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps a loopback ollama-local host usable for the local host", async () => {
    providerKind.value = "none";
    localFlag.value = true;

    await POST(makeRequest("ollama-local", { baseUrl: "http://127.0.0.1:11434" }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:11434/api/tags");
  });
});
