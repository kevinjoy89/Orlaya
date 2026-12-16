import { describe, it, expect, vi, beforeEach } from "vitest";

// PUT /api/providers/[id] 能改写 providerSpecificData.baseUrl，而该字段会被
// chat executor 与 provider 验证路由服务端 fetch，必须在写入侧拦截

const { updateConnMock, getConnMock, localFlag } = vi.hoisted(() => ({
  updateConnMock: vi.fn(),
  getConnMock: vi.fn(),
  localFlag: { value: false },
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
vi.mock("@/models", () => ({
  getProviderConnectionById: getConnMock,
  updateProviderConnection: updateConnMock,
  getProviderNodes: vi.fn(async () => []),
}));
vi.mock("@/lib/providerConnectionResponse", () => ({
  toProviderConnectionResponse: (c: unknown) => c,
  usesAwsCredentialForm: () => false,
}));
vi.mock("@/lib/providerNormalization", () => ({
  normalizeProxyConfig: () => ({
    connectionProxyEnabled: false,
    connectionProxyUrl: "",
    connectionNoProxy: "",
    hasAnyProxyField: false,
  }),
  normalizeProviderSpecificData: (_p: string, _b: unknown, psd: unknown) => psd,
}));

const { PUT } = await import("../../src/server/routes/api/providers/[id]/route.js");

const params = { params: Promise.resolve({ id: "conn-1" }) };

function put(body: Record<string, unknown>) {
  return new Request("http://localhost/api/providers/conn-1", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  updateConnMock.mockReset();
  getConnMock.mockReset();
  localFlag.value = false;
  getConnMock.mockResolvedValue({
    id: "conn-1",
    provider: "openai-compatible-chat-x",
    authType: "apikey",
    providerSpecificData: {},
  });
  updateConnMock.mockResolvedValue({ id: "conn-1" });
});

describe("PUT /api/providers/[id]: baseUrl is SSRF-guarded at write time", () => {
  it("rejects an internal baseUrl for a remote caller", async () => {
    const res = await PUT(
      put({ providerSpecificData: { baseUrl: "http://169.254.169.254" } }),
      params,
    );
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("URL not allowed");
    expect(updateConnMock).not.toHaveBeenCalled();
  });

  it("accepts a public baseUrl", async () => {
    const res = await PUT(
      put({ providerSpecificData: { baseUrl: "https://api.example.com/v1" } }),
      params,
    );

    expect(res.status).toBeLessThan(400);
    expect(updateConnMock).toHaveBeenCalled();
  });

  it("keeps a self-hosted baseUrl usable for the local host", async () => {
    localFlag.value = true;
    const res = await PUT(
      put({ providerSpecificData: { baseUrl: "http://127.0.0.1:11434/v1" } }),
      params,
    );

    expect(res.status).toBeLessThan(400);
    expect(updateConnMock).toHaveBeenCalled();
  });
});
