import { describe, it, expect, vi, beforeEach } from "vitest";

// Port of the dashboard-guard regression cases to the framework-agnostic
// guard (src/server/guard.ts). Same path lists, same decisions, same bodies —
// only the transport changed (plain Request in, Response or null out).
const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  validateApiKey: vi.fn(),
  getConsistentMachineId: vi.fn(),
  verifyDashboardAuthToken: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: mocks.getSettings,
  validateApiKey: mocks.validateApiKey,
}));

vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: mocks.getConsistentMachineId,
}));

vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardAuthToken: mocks.verifyDashboardAuthToken,
}));

const { dispatchGuard, isLocalRequest, __test__ } = await import("../../src/server/guard.js");

const PEER_TOKEN = "peer-token-fixture";

function request(pathname, headers = {}) {
  const url = `http://localhost:20128${pathname}`;
  const h = new Headers(headers);
  return new Request(url, { headers: h });
}

// A request that actually came through the gateway acceptor: peer IP stamped
// from the TCP socket and proven by the per-process secret.
function localRequest(pathname, headers = {}) {
  return request(pathname, { "x-9r-peer-token": PEER_TOKEN, "x-9r-real-ip": "127.0.0.1", ...headers });
}

async function body(response) {
  return JSON.parse(await response.text());
}

describe("server guard public LLM API access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;
    process.env.NODE_ENV = "production";
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
  });

  it("allows loopback public LLM API without API key", async () => {
    const response = await dispatchGuard(localRequest("/v1/chat/completions"));
    expect(response).toBeNull();
    expect(mocks.validateApiKey).not.toHaveBeenCalled();
  });

  it("rejects remote Host-spoof when real peer IP is non-loopback", async () => {
    const response = await dispatchGuard(localRequest("/v1/chat/completions", {
      "x-9r-real-ip": "10.204.111.34",
    }));

    expect(response!.status).toBe(401);
    expect(await body(response!)).toEqual({ error: "API key required for remote API access" });
  });

  it("allows loopback peer IP regardless of Host", async () => {
    const response = await dispatchGuard(localRequest("/v1/chat/completions"));
    expect(response).toBeNull();
  });

  it("rejects remote rewritten public LLM API without API key", async () => {
    const response = await dispatchGuard(request("/api/v1/chat/completions"));
    expect(response!.status).toBe(401);
    expect(await body(response!)).toEqual({ error: "API key required for remote API access" });
  });

  it("allows loopback rewritten public LLM API without API key", async () => {
    const response = await dispatchGuard(localRequest("/api/v1/chat/completions"));
    expect(response).toBeNull();
  });

  it("rejects remote beta public LLM API without API key", async () => {
    const response = await dispatchGuard(request("/v1beta/models"));
    expect(response!.status).toBe(401);
  });

  it("rejects remote codex rewrite without API key", async () => {
    const response = await dispatchGuard(request("/codex/x"));
    expect(response!.status).toBe(401);
  });

  it("rejects remote /responses rewrite without API key", async () => {
    const response = await dispatchGuard(request("/responses"));
    expect(response!.status).toBe(401);
  });

  it("allows remote /responses rewrite with a valid API key", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await dispatchGuard(request("/responses", { authorization: "Bearer sk-valid" }));

    expect(response).toBeNull();
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote public LLM API with valid bearer API key", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await dispatchGuard(request("/api/v1/chat/completions", { authorization: "Bearer sk-valid" }));

    expect(response).toBeNull();
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote public LLM API with valid x-api-key", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await dispatchGuard(request("/v1/web/fetch", { "x-api-key": "sk-valid" }));

    expect(response).toBeNull();
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });

  it("allows remote beta public LLM API with valid Google key query parameter", async () => {
    mocks.validateApiKey.mockResolvedValue(true);

    const response = await dispatchGuard(request("/v1beta/models?key=sk-valid"));

    expect(response).toBeNull();
    expect(mocks.validateApiKey).toHaveBeenCalledWith("sk-valid");
  });
});

describe("server guard local-only access", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;
    process.env.NODE_ENV = "production";
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
  });

  it("rejects local-only route from non-loopback host without CLI token", async () => {
    const response = await dispatchGuard(request("/api/mcp/filesystem/sse"));

    expect(response!.status).toBe(403);
    expect(await body(response!)).toEqual({ error: "Local only: CLI token required" });
  });

  it("rejects local-only route on loopback when requireLogin=true and no JWT", async () => {
    const response = await dispatchGuard(localRequest("/api/mcp/filesystem/sse", {
      origin: "http://localhost:20128",
    }));

    expect(response!.status).toBe(403);
  });

  it("allows local-only route on loopback when requireLogin=false", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: false });

    const response = await dispatchGuard(localRequest("/api/mcp/filesystem/sse", {
      origin: "http://localhost:20128",
    }));

    expect(response).toBeNull();
  });

  it("rejects local-only route when Origin is non-loopback (CSRF block)", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: false });

    const response = await dispatchGuard(localRequest("/api/mcp/filesystem/sse", {
      origin: "http://evil.example.com",
    }));

    expect(response!.status).toBe(403);
  });

  it("allows local-only route with valid CLI token", async () => {
    const response = await dispatchGuard(request("/api/mcp/filesystem/sse", {
      "x-orlaya-cli-token": "cli-token",
    }));

    expect(response).toBeNull();
  });
});

describe("server guard dashboard redirects", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;
    process.env.NODE_ENV = "production";
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
  });

  it("redirects unauthenticated /dashboard to /login with the legacy contract", async () => {
    const response = await dispatchGuard(localRequest("/dashboard"));

    expect(response!.status).toBe(307);
    expect(response!.headers.get("location")).toBe("/login");
    expect(await response!.text()).toBe("/login");
  });

  it("redirects / to /dashboard", async () => {
    const response = await dispatchGuard(request("/"));

    expect(response!.status).toBe(307);
    expect(response!.headers.get("location")).toBe("/dashboard");
    expect(await response!.text()).toBe("/dashboard");
  });

  it("passes /dashboard through when requireLogin is disabled", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: false });

    const response = await dispatchGuard(localRequest("/dashboard"));
    expect(response).toBeNull();
  });
});

describe("server guard helpers", () => {
  beforeEach(() => {
    process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;
    process.env.NODE_ENV = "production";
  });

  it("extracts bearer API keys before x-api-key", () => {
    const apiRequest = request("/v1/chat/completions", {
      authorization: "Bearer bearer-key",
      "x-api-key": "header-key",
    });

    expect(__test__.extractApiKey(apiRequest)).toBe("bearer-key");
  });

  it("extracts Google API keys after x-api-key", () => {
    const apiRequest = request("/v1beta/models?key=query-key", {
      "x-api-key": "header-key",
      "x-goog-api-key": "google-key",
    });

    expect(__test__.extractApiKey(apiRequest)).toBe("header-key");
  });

  it("treats via-proxy requests as non-local", () => {
    const proxied = localRequest("/v1/models", { "x-9r-via-proxy": "1" });
    expect(isLocalRequest(proxied)).toBe(false);
  });
});

// The session cookie is SameSite=Lax, so it still rides along on same-site
// requests: a page on another loopback port or on a sibling subdomain could send
// state-changing calls as the user, with a text/plain body that request.json()
// parses all the same. Browsers state the initiator's relation to the target
// themselves in Sec-Fetch-Site; the Origin header is the fallback for clients
// that do not send it
describe("server guard session-cookie CSRF", () => {
  const WRITE = "/api/oauth/openai/exchange";

  function write(method, headers) {
    return new Request(`http://localhost:20128${WRITE}`, {
      method,
      headers: new Headers({
        "x-9r-peer-token": PEER_TOKEN,
        "x-9r-real-ip": "10.9.8.7",
        cookie: "auth_token=session",
        "content-type": "text/plain",
        ...headers,
      }),
    });
  }

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;
    process.env.NODE_ENV = "production";
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockImplementation(async (token) => token === "session");
  });

  it("passes a write the browser reports as same-origin", async () => {
    const response = await dispatchGuard(
      write("POST", { origin: "http://localhost:20128", "sec-fetch-site": "same-origin" })
    );

    expect(response).toBeNull();
  });

  it("rejects a write the browser reports as same-site", async () => {
    const response = await dispatchGuard(
      write("POST", { origin: "http://127.0.0.1:9999", "sec-fetch-site": "same-site" })
    );

    expect(response!.status).toBe(403);
    expect(await body(response!)).toEqual({ error: "Cross-origin request rejected" });
  });

  it("rejects a write the browser reports as cross-site", async () => {
    const response = await dispatchGuard(write("PATCH", { "sec-fetch-site": "cross-site" }));

    expect(response!.status).toBe(403);
  });

  it("rejects a write from another origin when Sec-Fetch-Site is absent", async () => {
    const response = await dispatchGuard(write("POST", { origin: "https://sibling.example.com" }));

    expect(response!.status).toBe(403);
  });

  it("keeps letting a loopback proxy relay a write when Sec-Fetch-Site is absent", async () => {
    const response = await dispatchGuard(write("POST", { origin: "http://localhost:3000" }));

    expect(response).toBeNull();
  });

  it("does not judge reads", async () => {
    const response = await dispatchGuard(write("GET", { "sec-fetch-site": "cross-site" }));

    expect(response).toBeNull();
  });

  it("does not apply to a caller proving itself with the CLI token", async () => {
    const response = await dispatchGuard(
      write("DELETE", { "sec-fetch-site": "cross-site", cookie: "", "x-orlaya-cli-token": "cli-token" })
    );

    expect(response).toBeNull();
  });

  it("does not apply when login is off and no session cookie is sent", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: false });

    const response = await dispatchGuard(write("POST", { cookie: "", "sec-fetch-site": "cross-site" }));

    expect(response).toBeNull();
  });

  it("guards the always-protected routes the same way", async () => {
    const alwaysProtected = new Request("http://localhost:20128/api/settings/database", {
      method: "POST",
      headers: new Headers({ cookie: "auth_token=session", "sec-fetch-site": "same-site" }),
    });

    const response = await dispatchGuard(alwaysProtected);

    expect(response!.status).toBe(403);
  });

  it("requires dashboard authorization for provider validation and model discovery", async () => {
    const probe = (headers: HeadersInit) => dispatchGuard(
      new Request("http://localhost:20128/api/provider-nodes/validate", {
        method: "POST", headers, body: JSON.stringify({ includeModels: true }),
      })
    );
    mocks.validateApiKey.mockResolvedValue(true);
    expect((await probe({}))?.status).toBe(401);
    expect((await probe({ authorization: "Bearer inference" }))?.status).toBe(401);
    expect((await probe({ cookie: "auth_token=session", "sec-fetch-site": "cross-site" }))?.status).toBe(403);
    expect(await probe({ cookie: "auth_token=session", "sec-fetch-site": "same-origin" })).toBeNull();
  });

  it("normalizes mixed-case Sec-Fetch-Site headers", async () => {
    const response = await dispatchGuard(
      write("POST", { origin: "http://localhost:20128", "sec-fetch-site": " Same-Origin " })
    );

    expect(response).toBeNull();
  });

  it("protects /api/auth/oidc/test and /api/auth/saml/test against unauthenticated access and CSRF", async () => {
    for (const testPath of ["/api/auth/oidc/test", "/api/auth/saml/test"]) {
      const unauth = await dispatchGuard(
        new Request(`http://localhost:20128${testPath}`, { method: "POST" })
      );
      expect(unauth!.status).toBe(401);

      const sameSite = await dispatchGuard(
        new Request(`http://localhost:20128${testPath}`, {
          method: "POST",
          headers: new Headers({
            cookie: "auth_token=session",
            "sec-fetch-site": "same-site",
          }),
        })
      );
      expect(sameSite!.status).toBe(403);

      const crossSite = await dispatchGuard(
        new Request(`http://localhost:20128${testPath}`, {
          method: "POST",
          headers: new Headers({
            cookie: "auth_token=session",
            "sec-fetch-site": "cross-site",
          }),
        })
      );
      expect(crossSite!.status).toBe(403);
    }
  });

  it("keeps public OIDC and SAML flow endpoints accessible without a session", async () => {
    for (const publicPath of ["/api/auth/oidc/start", "/api/auth/oidc/callback", "/api/auth/saml/acs"]) {
      const response = await dispatchGuard(new Request(`http://localhost:20128${publicPath}`, { method: "POST" }));
      expect(response).toBeNull();
    }
  });
});
