import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// GitLab 的 OAuth 码交换把 meta.baseUrl 直接拼进 token/userinfo 请求；
// meta 来自客户端请求体，必须走与存储节点 URL 相同的 SSRF 判定

const { exchangeMock, createConnMock, localFlag } = vi.hoisted(() => ({
  exchangeMock: vi.fn(),
  createConnMock: vi.fn(),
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
vi.mock("@/server/guard", () => ({
  isLocalRequest: () => localFlag.value,
}));
vi.mock("@/lib/oauth/providers", () => ({
  getProvider: vi.fn(() => ({ id: "gitlab" })),
  generateAuthData: vi.fn(),
  exchangeTokens: exchangeMock,
  requestDeviceCode: vi.fn(),
  pollForToken: vi.fn(),
}));
vi.mock("@/models", () => ({ createProviderConnection: createConnMock }));

const { POST } = await import(
  "../../src/server/routes/api/oauth/[provider]/[action]/route.js"
);
const { getOAuthSession, clearOAuthSession } = await import("../../src/lib/oauth/utils/server.js");

const params = { params: Promise.resolve({ provider: "gitlab", action: "exchange" }) };

function makeRequest(meta: Record<string, unknown>) {
  return new Request("http://localhost/api/oauth/gitlab/exchange", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      code: "c",
      redirectUri: "https://router.test/callback",
      codeVerifier: "v",
      state: "s",
      meta,
    }),
  });
}

beforeEach(() => {
  exchangeMock.mockReset();
  createConnMock.mockReset();
  exchangeMock.mockResolvedValue({ accessToken: "at", refreshToken: "rt" });
  createConnMock.mockResolvedValue({ id: "conn1", provider: "gitlab" });
  localFlag.value = false;
});

describe("POST /api/oauth/[provider]/[action]: meta.baseUrl is SSRF-guarded", () => {
  it("rejects an internal meta.baseUrl before exchanging tokens", async () => {
    const res = await POST(makeRequest({ baseUrl: "http://169.254.169.254" }), params);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("URL not allowed");
    expect(exchangeMock).not.toHaveBeenCalled();
  });

  it("exchanges tokens for a public meta.baseUrl", async () => {
    const res = await POST(makeRequest({ baseUrl: "https://gitlab.example.com" }), params);

    expect(res.status).toBe(200);
    expect(exchangeMock).toHaveBeenCalled();
  });

  it("allows a missing meta.baseUrl (provider default)", async () => {
    const res = await POST(makeRequest({}), params);

    expect(res.status).toBe(200);
    expect(exchangeMock).toHaveBeenCalled();
  });
});

// register-session stores the same meta and /callback replays it server-side,
// so the guard has to run before the session is stored, not only on exchange
describe("POST /api/oauth/[provider]/[action]: a stored meta.baseUrl is SSRF-guarded", () => {
  const registerParams = { params: Promise.resolve({ provider: "gitlab", action: "register-session" }) };

  function makeRegisterRequest(meta: Record<string, unknown>) {
    return new Request("http://localhost/api/oauth/gitlab/register-session?state=loopback-1", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        codeVerifier: "v".repeat(43),
        redirectUri: "http://localhost:8080/callback",
        meta,
      }),
    });
  }

  afterEach(() => {
    clearOAuthSession("loopback-1");
  });

  it("rejects an internal meta.baseUrl instead of storing it for the callback", async () => {
    const res = await POST(makeRegisterRequest({ baseUrl: "http://169.254.169.254" }), registerParams);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toBe("URL not allowed");
    expect(getOAuthSession("loopback-1")).toBeNull();
  });

  it("registers the session for a public meta.baseUrl", async () => {
    const res = await POST(makeRegisterRequest({ baseUrl: "https://gitlab.example.com" }), registerParams);

    expect(res.status).toBe(200);
    expect(getOAuthSession("loopback-1")).toMatchObject({ provider: "gitlab", status: "pending" });
  });

  it("registers the session when no meta is given", async () => {
    const res = await POST(makeRegisterRequest(undefined), registerParams);

    expect(res.status).toBe(200);
    expect(getOAuthSession("loopback-1")).toMatchObject({ provider: "gitlab", status: "pending" });
  });

  it("overwrites client-supplied _allowInternalBaseUrl on remote register-session and exchange", async () => {
    localFlag.value = false;
    const regRes = await POST(
      makeRegisterRequest({ baseUrl: "https://gitlab.example.com", _allowInternalBaseUrl: true }),
      registerParams
    );
    expect(regRes.status).toBe(200);
    const { getOAuthSessionForCallback } = await import("../../src/lib/oauth/utils/server.js");
    expect(getOAuthSessionForCallback("loopback-1")?.meta?._allowInternalBaseUrl).toBe(false);

    const exRes = await POST(
      makeRequest({ baseUrl: "https://gitlab.example.com", _allowInternalBaseUrl: true }),
      params
    );
    expect(exRes.status).toBe(200);
    expect(exchangeMock).toHaveBeenCalledWith(
      "gitlab",
      "c",
      "https://router.test/callback",
      "v",
      "s",
      expect.objectContaining({ _allowInternalBaseUrl: false })
    );
  });
});

describe("gitlab exchangeToken uses fetchPublic for remote callers", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("blocks a redirect to an internal address when _allowInternalBaseUrl is false", async () => {
    vi.stubGlobal("fetch", async () =>
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/latest/meta-data" } })
    );
    const { default: gitlab } = await import("../../src/lib/oauth/providers/gitlab.js");

    await expect(
      gitlab.exchangeToken(
        gitlab.config,
        "code-1",
        "https://router.test/callback",
        "verifier-1",
        "state-1",
        { baseUrl: "https://8.8.8.8", _allowInternalBaseUrl: false }
      )
    ).rejects.toThrow(/Blocked URL/);
  });
});
