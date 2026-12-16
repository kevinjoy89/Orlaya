import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Regression: the gemini/vertex/vertex-partner key probes interpolated the raw
// API key into the query string. A key containing "&", "#" or whitespace
// corrupts the query structure (extra parameters, truncated key, misdirected
// request), making validation behavior unpredictable. The sibling google-pse
// probe in the same file already encodes — these sites must too.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

vi.mock("@/models", () => ({
  getProviderNodeById: vi.fn(async () => null),
}));
vi.mock("@/lib/providerNormalization", () => ({
  normalizeProviderId: (p) => p,
}));
vi.mock("engine/config/providers.js", () => ({
  resolveOllamaLocalHost: () => "http://127.0.0.1:11434",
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
  isOpenAICompatibleProvider: vi.fn(() => false),
  isAnthropicCompatibleProvider: vi.fn(() => false),
  isCustomEmbeddingProvider: vi.fn(() => false),
  isWebCookieProvider: {},
  AI_PROVIDERS: {},
}));

const { POST: validateProvider } = await import("../../src/server/routes/api/providers/validate/route.js");

const makeRequest = (provider, apiKey) =>
  new Request("http://localhost/api/providers/validate", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ provider, apiKey }),
  });

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  // A 401 from any URL is enough to end the probe and record the call.
  fetchMock.mockResolvedValue(new Response("{}", { status: 401 }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("providers/validate: API keys are URL-encoded in query strings", () => {
  it.each(["gemini", "vertex", "vertex-partner"])(
    "%s probe encodes the key before interpolation",
    async (provider) => {
      const trickyKey = "abc&evil=1#frag test";
      await validateProvider(makeRequest(provider, trickyKey));

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [calledUrl] = fetchMock.mock.calls[0];
      expect(calledUrl).toContain("key=abc%26evil%3D1%23frag%20test");
      expect(calledUrl).not.toContain("evil=1");
      expect(calledUrl).not.toContain("#frag");
    },
  );
});
