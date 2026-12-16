// Routes that spawn child processes or read host secrets must not be reachable
// from a remote caller, and the ones that hand out credentials must require a
// session even when login is switched off.
//
// The guard classifies by path prefix, so a route that reads the user's home
// directory (the Xiaomi credential file) or runs `npm install` (pxpipe) has to
// be listed explicitly — the sibling OAuth auto-import routes already were.
import { describe, it, expect, vi, beforeEach } from "vitest";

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

const { dispatchGuard, GUARD_PATH_LISTS } = await import("../../src/server/guard.js");

const PEER_TOKEN = "peer-token-fixture";

function request(pathname, headers = {}) {
  return new Request(`http://localhost:20128${pathname}`, { headers: new Headers(headers) });
}

/** A request that actually came through the gateway acceptor. */
function localRequest(pathname, headers = {}) {
  return request(pathname, { "x-9r-peer-token": PEER_TOKEN, "x-9r-real-ip": "127.0.0.1", ...headers });
}

/** A request from another machine, forwarded onto the loopback interface. */
function remoteRequest(pathname, headers = {}) {
  return request(pathname, { "x-9r-peer-token": PEER_TOKEN, "x-9r-real-ip": "203.0.113.9", ...headers });
}

async function body(response) {
  return JSON.parse(await response.text());
}

describe("guard path classification", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;
    process.env.NODE_ENV = "production";
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.validateApiKey.mockResolvedValue(false);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);
  });

  it.each([
    "/api/oauth/xiaomi-mimo/auto-import",
    "/api/pxpipe/install",
    "/api/provider-link/browser",
    "/api/provider-link/session",
    "/api/provider-link/open-dashboard",
  ])("keeps %s local-only", async (pathname) => {
    const response = await dispatchGuard(remoteRequest(pathname));

    expect(response.status).toBe(403);
    expect((await body(response)).error).toBe("Local only: CLI token required");
  });

  it("lists all host-secret and spawn routes in the local-only path list", () => {
    expect(GUARD_PATH_LISTS.LOCAL_ONLY_PATHS).toContain("/api/oauth/xiaomi-mimo/auto-import");
    expect(GUARD_PATH_LISTS.LOCAL_ONLY_PATHS).toContain("/api/pxpipe/install");
    expect(GUARD_PATH_LISTS.LOCAL_ONLY_PATHS).toContain("/api/provider-link/browser");
    expect(GUARD_PATH_LISTS.LOCAL_ONLY_PATHS).toContain("/api/provider-link/session");
    expect(GUARD_PATH_LISTS.LOCAL_ONLY_PATHS).toContain("/api/provider-link/open-dashboard");
    expect(GUARD_PATH_LISTS.ALWAYS_PROTECTED).toContain("/api/provider-link/browser");
    expect(GUARD_PATH_LISTS.ALWAYS_PROTECTED).toContain("/api/provider-link/session");
    expect(GUARD_PATH_LISTS.ALWAYS_PROTECTED).toContain("/api/provider-link/open-dashboard");
  });

  it("requires a session for host credential routes even when login is off", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: false });
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);

    for (const pathname of [
      "/api/oauth/xiaomi-mimo/auto-import",
      "/api/provider-link/browser",
      "/api/provider-link/session",
      "/api/provider-link/open-dashboard",
    ]) {
      const response = await dispatchGuard(localRequest(pathname));
      expect(response.status).toBe(401);
      expect((await body(response)).error).toBe("Unauthorized");
    }
  });

  it("admits desktop shell requests to host credential routes when login is off", async () => {
    process.env.ORLAYA_PANEL_GUARD_TOKEN = "shell-guard-token-fixture";
    mocks.getSettings.mockResolvedValue({ requireLogin: false });
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);

    try {
      for (const pathname of [
        "/api/provider-link/browser",
        "/api/provider-link/session",
        "/api/provider-link/open-dashboard",
      ]) {
        const response = await dispatchGuard(
          localRequest(pathname, {
            "user-agent": "Orlaya/0.1.0 OrlayaGuard/shell-guard-token-fixture",
          }),
        );
        expect(response).toBeNull();
      }
    } finally {
      delete process.env.ORLAYA_PANEL_GUARD_TOKEN;
    }
  });

  it("rejects desktop shell requests without a session when login is on", async () => {
    process.env.ORLAYA_PANEL_GUARD_TOKEN = "shell-guard-token-fixture";
    mocks.getSettings.mockResolvedValue({ requireLogin: true });
    mocks.verifyDashboardAuthToken.mockResolvedValue(false);

    try {
      const response = await dispatchGuard(
        localRequest("/api/provider-link/browser", {
          "user-agent": "Orlaya/0.1.0 OrlayaGuard/shell-guard-token-fixture",
        }),
      );
      expect(response.status).toBe(403);
      expect((await body(response)).error).toBe("Local only: CLI token required");
    } finally {
      delete process.env.ORLAYA_PANEL_GUARD_TOKEN;
    }
  });

  it("admits the Xiaomi credential import for a local caller with a session", async () => {
    mocks.verifyDashboardAuthToken.mockResolvedValue(true);

    const response = await dispatchGuard(localRequest("/api/oauth/xiaomi-mimo/auto-import"));

    expect(response).toBeNull();
  });

  it("admits the Xiaomi credential import for a CLI token holder", async () => {
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");

    const response = await dispatchGuard(request("/api/oauth/xiaomi-mimo/auto-import", {
      "x-orlaya-cli-token": "cli-token",
    }));

    expect(response).toBeNull();
  });

  it("keeps the always-protected list free of a stale /api/cloud entry", () => {
    expect(GUARD_PATH_LISTS.ALWAYS_PROTECTED).not.toContain("/api/cloud");
  });
});
