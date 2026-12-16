// POST /api/auth/logout is a public endpoint. Its response carries a
// Set-Cookie that deletes the session cookie, and the browser applies it
// whether or not the request carried a session — so a cross-site form POST
// could force the victim out of the dashboard without any credential.
//
// The Origin header is the signal: browsers always send it on a POST, and a
// cross-site initiator cannot make it match this server's origin.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  validateApiKey: vi.fn(),
  getConsistentMachineId: vi.fn(),
  verifyDashboardAuthToken: vi.fn(),
  clearDashboardAuthCookie: vi.fn(),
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
  clearDashboardAuthCookie: mocks.clearDashboardAuthCookie,
}));

const { POST } = await import("../../src/server/routes/api/auth/logout/route.js");
const { runWithRequestState, CookieJar } = await import("../../src/server/context.js");

function callLogout(origin?: string, secFetchSite?: string) {
  const headers = new Headers();
  if (origin) headers.set("origin", origin);
  if (secFetchSite) headers.set("sec-fetch-site", secFetchSite);
  const request = new Request("http://127.0.0.1:20128/api/auth/logout", {
    method: "POST",
    headers,
  });
  return runWithRequestState(
    {
      headers,
      cookies: new CookieJar("auth_token=session-value"),
      peerAddress: "127.0.0.1",
      viaProxy: false,
      requestId: 1,
    },
    () => POST(request)
  );
}

describe("logout cross-origin protection", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
  });

  it("rejects a cross-site logout and keeps the session cookie", async () => {
    const response = await callLogout("https://evil.example");

    expect(response.status).toBe(403);
    expect(mocks.clearDashboardAuthCookie).not.toHaveBeenCalled();
  });

  it("allows a same-origin logout", async () => {
    const response = await callLogout("http://127.0.0.1:20128");

    expect(response.status).toBe(200);
    expect(mocks.clearDashboardAuthCookie).toHaveBeenCalled();
  });

  it("allows a loopback origin from another local port", async () => {
    const response = await callLogout("http://localhost:5173");

    expect(response.status).toBe(200);
    expect(mocks.clearDashboardAuthCookie).toHaveBeenCalled();
  });

  it("allows a request without an Origin header (CLI, curl)", async () => {
    const response = await callLogout();

    expect(response.status).toBe(200);
    expect(mocks.clearDashboardAuthCookie).toHaveBeenCalled();
  });

  it("rejects an opaque origin", async () => {
    const response = await callLogout("null");

    expect(response.status).toBe(403);
    expect(mocks.clearDashboardAuthCookie).not.toHaveBeenCalled();
  });

  it("rejects a same-site or cross-site logout reported by Sec-Fetch-Site", async () => {
    const sameSite = await callLogout("http://localhost:5173", "same-site");
    expect(sameSite.status).toBe(403);

    const crossSite = await callLogout("https://evil.example", "cross-site");
    expect(crossSite.status).toBe(403);

    expect(mocks.clearDashboardAuthCookie).not.toHaveBeenCalled();
  });
});
