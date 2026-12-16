import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// OIDC 测试路由与 OAuth 码交换都会把调用方提供的 URL 交给服务端 fetch，
// 必须走与存储节点 URL 相同的 SSRF 判定

const { fetchMock, discoveryMock, probeMock, localFlag, settingsMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  discoveryMock: vi.fn(),
  probeMock: vi.fn(),
  localFlag: { value: false },
  settingsMock: vi.fn(),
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
vi.mock("@/lib/localDb", () => ({ getSettings: settingsMock }));
vi.mock("@/server/context", () => ({
  requestCookies: () => ({ get: () => ({ value: "t" }) }),
}));
vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardAuthToken: async () => true,
}));
vi.mock("@/lib/auth/oidc", () => ({
  fetchOidcDiscovery: discoveryMock,
  probeOidcClientSecret: probeMock,
  getPublicOrigin: () => "https://router.test",
}));

const { POST } = await import("../../src/server/routes/api/auth/oidc/test/route.js");

function makeRequest(body: Record<string, unknown>) {
  return new Request("http://localhost/api/auth/oidc/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  discoveryMock.mockReset();
  probeMock.mockReset();
  localFlag.value = false;
  settingsMock.mockResolvedValue({ requireLogin: true });
  discoveryMock.mockResolvedValue({
    token_endpoint: "https://idp.example.com/token",
    authorization_endpoint: "https://idp.example.com/auth",
  });
  probeMock.mockResolvedValue({ tested: true, valid: true });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("POST /api/auth/oidc/test: caller-supplied URLs are SSRF-guarded", () => {
  it("rejects a private issuerUrl before fetching discovery", async () => {
    const res = await POST(makeRequest({ issuerUrl: "http://169.254.169.254", clientId: "c" }));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("Issuer URL not allowed");
    expect(discoveryMock).not.toHaveBeenCalled();
  });

  it("rejects a discovery document whose token_endpoint is internal", async () => {
    discoveryMock.mockResolvedValue({
      token_endpoint: "http://10.0.0.9/token",
      authorization_endpoint: "https://idp.example.com/auth",
    });

    const res = await POST(
      makeRequest({ issuerUrl: "https://idp.example.com", clientId: "c", clientSecret: "s" })
    );
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("Token endpoint not allowed");
    expect(probeMock).not.toHaveBeenCalled();
  });

  it("proceeds for a public issuer and public token endpoint", async () => {
    const res = await POST(
      makeRequest({ issuerUrl: "https://idp.example.com", clientId: "c", clientSecret: "s" })
    );

    expect(res.status).toBe(200);
    expect(discoveryMock).toHaveBeenCalledWith("https://idp.example.com");
    expect(probeMock).toHaveBeenCalled();
  });
});
