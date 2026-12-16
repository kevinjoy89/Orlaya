import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// 连接测试路径的 SSRF 断言：ollama-local 与 azure 的 host 都来自存储记录
// （providerNormalization 允许 POST /api/providers 写入 ollama-local 的 baseUrl）

const { fetchMock, connMock, localFlag } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  connMock: vi.fn(),
  localFlag: { value: false },
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: connMock,
  updateProviderConnection: vi.fn(),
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
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
}));
vi.mock("@/lib/network/proxyTest", () => ({ testProxyUrl: vi.fn() }));
vi.mock("engine/config/providers.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    resolveOllamaLocalHost: (conn: any) =>
      conn.providerSpecificData?.baseUrl || "http://127.0.0.1:11434",
  };
});

const { testSingleConnection } = await import(
  "../../src/server/routes/api/providers/[id]/test/testUtils.js"
);

const request = new Request("http://localhost/api/providers/x/test", { method: "POST" });

function conn(provider: string, psd: Record<string, unknown>) {
  return {
    id: "c1",
    provider,
    authType: "apikey",
    apiKey: "k",
    providerSpecificData: psd,
  };
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
  connMock.mockReset();
  localFlag.value = false;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("testSingleConnection: stored hosts are SSRF-guarded", () => {
  it("rejects a private ollama-local host for a remote caller", async () => {
    connMock.mockResolvedValue(conn("ollama-local", { baseUrl: "http://169.254.169.254" }));

    const result = await testSingleConnection("c1", request);

    expect(result.valid).toBe(false);
    expect(result.error).toBe("URL not allowed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a private azure endpoint for a remote caller", async () => {
    connMock.mockResolvedValue(
      conn("azure", { azureEndpoint: "http://10.0.0.7/openai" })
    );

    const result = await testSingleConnection("c1", request);

    expect(result.valid).toBe(false);
    expect(result.error).toBe("URL not allowed");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still probes a local ollama-local host for the local host", async () => {
    localFlag.value = true;
    connMock.mockResolvedValue(conn("ollama-local", { baseUrl: "http://127.0.0.1:11434" }));

    await testSingleConnection("c1", request);

    expect(fetchMock).toHaveBeenCalled();
    expect(String(fetchMock.mock.calls[0][0])).toBe("http://127.0.0.1:11434/api/tags");
  });
});
