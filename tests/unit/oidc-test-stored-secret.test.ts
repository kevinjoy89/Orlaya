import { describe, it, expect, vi, beforeEach } from "vitest";

// The settings API never returns the stored OIDC client secret, so the test
// route must not become a way to send it to a host the caller picks: the stored
// secret is only good for the issuer it was saved with

const { discoveryMock, probeMock, settingsMock } = vi.hoisted(() => ({
  discoveryMock: vi.fn(),
  probeMock: vi.fn(),
  settingsMock: vi.fn(),
}));

vi.mock("@/server/nodeUrlGuard.js", () => ({ isNodeUrlAllowed: async () => true }));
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

const SAVED_ISSUER = "https://idp.example.com";
const CALLER_ISSUER = "https://attacker.example";
const STORED_SECRET = "stored-client-secret";

function makeRequest(body: Record<string, unknown>) {
  return new Request("http://localhost/api/auth/oidc/test", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function probedSecret() {
  return probeMock.mock.calls.at(-1)?.[0]?.clientSecret;
}

beforeEach(() => {
  discoveryMock.mockReset();
  probeMock.mockReset();
  settingsMock.mockResolvedValue({
    requireLogin: true,
    oidcIssuerUrl: SAVED_ISSUER,
    oidcClientId: "client-1",
    oidcClientSecret: STORED_SECRET,
  });
  discoveryMock.mockImplementation(async (issuerUrl: string) => ({ token_endpoint: `${issuerUrl}/token` }));
  probeMock.mockResolvedValue({ tested: true, valid: true });
});

describe("POST /api/auth/oidc/test: the stored client secret stays bound to its issuer", () => {
  it("does not send the stored secret to an issuer named only by the caller", async () => {
    const res = await POST(makeRequest({ issuerUrl: CALLER_ISSUER }));

    expect(res.status).toBe(200);
    expect(discoveryMock).toHaveBeenCalledWith(CALLER_ISSUER);
    expect(probedSecret()).toBe("");
  });

  it("sends the stored secret when the caller names the saved issuer", async () => {
    await POST(makeRequest({ issuerUrl: SAVED_ISSUER }));

    expect(probedSecret()).toBe(STORED_SECRET);
  });

  it("sends the stored secret when the caller names no issuer", async () => {
    await POST(makeRequest({}));

    expect(discoveryMock).toHaveBeenCalledWith(SAVED_ISSUER);
    expect(probedSecret()).toBe(STORED_SECRET);
  });

  it("sends the secret the caller typed to any issuer", async () => {
    await POST(makeRequest({ issuerUrl: CALLER_ISSUER, clientSecret: "typed-secret" }));

    expect(probedSecret()).toBe("typed-secret");
  });

  it("treats a trailing slash as the saved issuer", async () => {
    await POST(makeRequest({ issuerUrl: `${SAVED_ISSUER}/` }));

    expect(probedSecret()).toBe(STORED_SECRET);
  });
});
