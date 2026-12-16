// The sign-in hand-off.
//
// The desktop app runs the identity provider flow in its own window, so the
// session cookie the callback sets may not reach the main window. The gateway
// parks the finished identity instead, and the main window claims it with
// the shell guard token - the only credential that proves "this is the app".
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
  setDashboardAuthCookie: vi.fn(),
}));

vi.mock("@/server/context", async (importOriginal) => ({
  ...(await importOriginal()),
  requestCookies: mocks.cookies,
}));

vi.mock("@/lib/auth/dashboardSession", async (importOriginal) => ({
  ...(await importOriginal()),
  setDashboardAuthCookie: mocks.setDashboardAuthCookie,
}));

const { POST } = await import("../../src/server/routes/api/auth/sso/claim/route.js");
const { parkSsoSession, claimSsoSession, clearSsoSession } = await import(
  "../../src/lib/auth/ssoHandoff.js"
);

const GUARD_TOKEN = "a".repeat(64);

function appRequest() {
  return new Request("http://127.0.0.1:20128/api/auth/sso/claim", {
    method: "POST",
    headers: { "user-agent": `Orlaya/0.1.0 OrlayaGuard/${GUARD_TOKEN}` },
  });
}

describe("SSO hand-off", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearSsoSession();
    mocks.cookies.mockReturnValue({ get: vi.fn(() => undefined), set: vi.fn() });
    mocks.setDashboardAuthCookie.mockResolvedValue(undefined);
    process.env.ORLAYA_PANEL_GUARD_TOKEN = GUARD_TOKEN;
  });

  it("hands the parked identity out exactly once", () => {
    parkSsoSession({ oidc: true, oidcEmail: "user@example.com" });

    expect(claimSsoSession()).toEqual({ oidc: true, oidcEmail: "user@example.com" });
    expect(claimSsoSession()).toBeNull();
  });

  it("lets the desktop app claim the session", async () => {
    parkSsoSession({ oidc: true, oidcEmail: "user@example.com" });

    const res = await POST(appRequest());
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.claimed).toBe(true);
    // The session cookie is set in the claiming window's response.
    expect(mocks.setDashboardAuthCookie).toHaveBeenCalledTimes(1);
    expect(mocks.setDashboardAuthCookie.mock.calls[0][2]).toMatchObject({ oidc: true });
  });

  it("refuses a caller that is not the desktop app", async () => {
    parkSsoSession({ oidc: true });

    const res = await POST(
      new Request("http://127.0.0.1:20128/api/auth/sso/claim", {
        method: "POST",
        headers: { "user-agent": "Mozilla/5.0" },
      }),
    );

    expect(res.status).toBe(403);
    expect(mocks.setDashboardAuthCookie).not.toHaveBeenCalled();
    // The parked identity is untouched: the app can still claim it.
    expect(claimSsoSession()).not.toBeNull();
  });

  it("reports when there is nothing to claim", async () => {
    const res = await POST(appRequest());

    expect(res.status).toBe(404);
    expect(mocks.setDashboardAuthCookie).not.toHaveBeenCalled();
  });
});
