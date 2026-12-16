/**
 * Verify u1s1 connection testing rejects missing/quota-only/fake API keys and
 * that GET /api/usage/[connectionId] backfills missing connection emails
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const originalFetch = globalThis.fetch;

const mocks = vi.hoisted(() => ({
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(async () => ({
    connectionProxyEnabled: false,
    connectionProxyUrl: "",
    connectionNoProxy: "",
    vercelRelayUrl: "",
    strictProxy: false,
  })),
  getUsageForProvider: vi.fn(),
}));

vi.mock("engine/index.js", () => ({}));
vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: mocks.getProviderConnectionById,
  updateProviderConnection: mocks.updateProviderConnection,
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
}));
vi.mock("@/lib/network/proxyTest", () => ({
  testProxyUrl: vi.fn(async () => ({ ok: true })),
}));
vi.mock("@/server/nodeUrlGuard.js", () => ({
  isNodeUrlAllowed: vi.fn(async () => true),
}));
vi.mock("engine/services/usage.js", () => ({
  getUsageForProvider: mocks.getUsageForProvider,
}));

describe("u1s1 connection validation and usage email backfill", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateProviderConnection.mockResolvedValue({});
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it("rejects quota-only u1s1 connections without an inference API key", async () => {
    const fetchSpy = vi.fn();
    globalThis.fetch = fetchSpy as any;

    mocks.getProviderConnectionById.mockResolvedValue({
      id: "u1-quota-only",
      provider: "u1s1-cn",
      authType: "apikey",
      apiKey: "",
      providerSpecificData: {
        quotaOnly: true,
        accessToken: "valid-browser-cookie",
      },
    });

    const { testSingleConnection } = await import(
      "@/server/routes/api/providers/[id]/test/testUtils"
    );
    const result = await testSingleConnection("u1-quota-only");

    expect(result.valid).toBe(false);
    expect(result.error).toBe("No API key configured (quota-only account)");
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "u1-quota-only",
      expect.objectContaining({
        testStatus: "error",
        lastError: "No API key configured (quota-only account)",
      }),
    );
  });

  it("rejects fake API keys and accepts valid API keys on u1s1-cn", async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      if (auth === "Bearer u1s1-real-key") {
        return new Response(JSON.stringify({ data: [] }), { status: 200 });
      }
      return new Response(JSON.stringify({ error: { code: "invalid_api_key" } }), { status: 401 });
    });
    globalThis.fetch = fetchMock as any;

    const { testSingleConnection } = await import(
      "@/server/routes/api/providers/[id]/test/testUtils"
    );

    mocks.getProviderConnectionById.mockResolvedValueOnce({
      id: "u1-fake",
      provider: "u1s1-cn",
      authType: "apikey",
      apiKey: "fake-key",
      providerSpecificData: {},
    });
    const fakeResult = await testSingleConnection("u1-fake");
    expect(fakeResult.valid).toBe(false);
    expect(fakeResult.error).toBe("Invalid API key");

    mocks.getProviderConnectionById.mockResolvedValueOnce({
      id: "u1-real",
      provider: "u1s1",
      authType: "apikey",
      apiKey: "u1s1-real-key",
      providerSpecificData: {},
    });
    const realResult = await testSingleConnection("u1-real");
    expect(realResult.valid).toBe(true);
    expect(realResult.error).toBeNull();
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://api.u1s1app.com/v1/models",
      expect.anything(),
    );
    expect(fetchMock).toHaveBeenNthCalledWith(
      2,
      "https://api.u1s1.dev/v1/models",
      expect.objectContaining({
        headers: { Authorization: "Bearer u1s1-real-key" },
      }),
    );
  });

  it("backfills full email on legacy u1s1 connections during usage refresh", async () => {
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "u1-legacy",
      provider: "u1s1-cn",
      authType: "apikey",
      name: "kevinjoy89 (535)",
      email: null,
      providerSpecificData: { accessToken: "sess", quotaOnly: true, u1s1Username: "kevinjoy89" },
    });
    mocks.getUsageForProvider.mockResolvedValue({
      plan: "u1s1 CN",
      quotas: { "Available Balance": { remaining: 0 } },
      raw: { email: "kevinjoy89@gmail.com" },
    });

    const { GET } = await import("@/server/routes/api/usage/[connectionId]/route");
    const response = await GET(
      new Request("http://localhost/api/usage/u1-legacy?force=1"),
      { params: Promise.resolve({ connectionId: "u1-legacy" }) },
    );

    expect(response.status).toBe(200);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("u1-legacy", {
      email: "kevinjoy89@gmail.com",
    });
  });
});
