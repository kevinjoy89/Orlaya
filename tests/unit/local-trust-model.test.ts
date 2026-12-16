import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The bare default password ("123456") is public knowledge. It used to work
// for every client that could reach the gateway, including any local process:
// logging in with it handed out a full dashboard session and with it every
// stored provider credential.
//
// The trust model now asks three questions instead of "is this loopback":
//   * shell identity       — the desktop app proves itself with the per-launch
//                            guard token in its user agent
//   * trusted reverse proxy — a published deployment treats everything that is
//                            not the app as remote
//   * standalone mode      — a gateway without a shell falls back to loopback
vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(async () => ({ password: null, requireLogin: true, authMode: "password" })),
}));

vi.mock("@/server/context", () => ({
  requestCookies: vi.fn(async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  })),
}));

const localTrust = await import("../../src/lib/auth/localTrust.js");
const { POST: LOGIN } = await import("../../src/server/routes/api/auth/login/route.js");

const ORIGINAL_ENV = { ...process.env };

function requestWith(headers: Record<string, string>) {
  return new Request("http://127.0.0.1:20128/api/auth/login", { headers });
}

function shellRequest(extra: Record<string, string> = {}) {
  const token = process.env.ORLAYA_PANEL_GUARD_TOKEN as string;
  return requestWith({ "user-agent": `Orlaya/0.1.0 OrlayaGuard/${token}`, ...extra });
}

beforeEach(() => {
  process.env.ORLAYA_PANEL_GUARD = "1";
  process.env.ORLAYA_PANEL_GUARD_TOKEN = "a".repeat(64);
  process.env.ORLAYA_TRUSTED_PROXY = "0";
  localTrust.setTrustedProxyEnabled(false);
});

afterEach(() => {
  process.env = { ...ORIGINAL_ENV };
  localTrust.setTrustedProxyEnabled(false);
});

describe("shell identity", () => {
  it("recognises the desktop app by its per-launch guard token", () => {
    expect(localTrust.hasShellIdentity(shellRequest())).toBe(true);
  });

  it("does not accept a request without the token", () => {
    expect(localTrust.hasShellIdentity(requestWith({ "user-agent": "curl/8.0" }))).toBe(false);
  });

  it("does not accept a guess of the token prefix", () => {
    expect(
      localTrust.hasShellIdentity(requestWith({ "user-agent": "OrlayaGuard/wrong-token" }))
    ).toBe(false);
  });

  it("does not accept the public client header as identity", () => {
    // The legacy header is in the open-source repository, so any local process
    // can send it — it must not stand in for the per-launch token.
    const req = requestWith({ "x-orlaya-client": "orlaya-app", "user-agent": "curl/8.0" });
    expect(localTrust.hasShellIdentity(req)).toBe(false);
  });

  it("treats the app as a trusted local client", () => {
    expect(localTrust.isTrustedLocalClient(shellRequest())).toBe(true);
  });

  it("does not treat an ordinary local process as a trusted local client", () => {
    expect(localTrust.isTrustedLocalClient(requestWith({ "user-agent": "curl/8.0" }))).toBe(false);
  });
});

describe("trusted reverse proxy switch", () => {
  it("is off by default", () => {
    expect(localTrust.isTrustedProxyEnabled()).toBe(false);
  });

  it("makes every non-app request remote when on", () => {
    localTrust.setTrustedProxyEnabled(true);
    expect(localTrust.isRemoteOnlyDeployment(requestWith({ "user-agent": "curl/8.0" }))).toBe(true);
    // The app itself stays local
    expect(localTrust.isRemoteOnlyDeployment(shellRequest())).toBe(false);
  });

  it("stays off when the setting says so", () => {
    localTrust.applyTrustedProxySetting({ trustedProxy: false });
    expect(localTrust.isTrustedProxyEnabled()).toBe(false);
  });

  it("turns on from the persisted setting", () => {
    localTrust.applyTrustedProxySetting({ trustedProxy: true });
    expect(localTrust.isTrustedProxyEnabled()).toBe(true);
  });

  it("cannot be turned off by the setting while the env var demands it", () => {
    process.env.ORLAYA_TRUSTED_PROXY = "1";
    localTrust.setTrustedProxyEnabled(true);
    localTrust.applyTrustedProxySetting({ trustedProxy: false });
    expect(localTrust.isTrustedProxyEnabled()).toBe(true);
  });
});

describe("standalone mode", () => {
  it("falls back to the loopback peer when there is no shell", () => {
    delete process.env.ORLAYA_PANEL_GUARD;
    delete process.env.ORLAYA_PANEL_GUARD_TOKEN;
    // The acceptor stamps x-9r-real-ip and proves it with the peer token
    process.env.NINEROUTER_PEER_TOKEN = "peer-token";
    const req = requestWith({ "x-9r-real-ip": "127.0.0.1", "x-9r-peer-token": "peer-token" });
    expect(localTrust.isTrustedLocalClient(req)).toBe(true);
  });

  it("does not fall back to a spoofed peer address", () => {
    delete process.env.ORLAYA_PANEL_GUARD;
    delete process.env.ORLAYA_PANEL_GUARD_TOKEN;
    process.env.NINEROUTER_PEER_TOKEN = "peer-token";
    const req = requestWith({ "x-9r-real-ip": "127.0.0.1", "x-9r-peer-token": "wrong" });
    expect(localTrust.isTrustedLocalClient(req)).toBe(false);
  });

  it("does not fall back to an address that came from forwarding headers", () => {
    delete process.env.ORLAYA_PANEL_GUARD;
    delete process.env.ORLAYA_PANEL_GUARD_TOKEN;
    process.env.NINEROUTER_PEER_TOKEN = "peer-token";
    // Behind a loopback reverse proxy the client has a say in that address: an
    // appending proxy keeps a seeded first hop and X-Real-IP often passes
    // through untouched, so the proxy hop is no proof of a local caller
    const req = requestWith({
      "x-9r-real-ip": "127.0.0.1",
      "x-9r-peer-token": "peer-token",
      "x-9r-via-proxy": "1",
    });
    expect(localTrust.isTrustedLocalClient(req)).toBe(false);
  });
});

describe("default password login", () => {
  function loginRequest(password: string, headers: Record<string, string> = {}) {
    return new Request("http://127.0.0.1:20128/api/auth/login", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ password }),
    });
  }

  it("is refused for an ordinary local process", async () => {
    const res = await LOGIN(loginRequest("123456", { "user-agent": "curl/8.0" }));
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("default_password_local_only");
    expect(body.success).toBe(false);
  });

  it("is accepted for the desktop app", async () => {
    const token = process.env.ORLAYA_PANEL_GUARD_TOKEN as string;
    const res = await LOGIN(loginRequest("123456", { "user-agent": `OrlayaGuard/${token}` }));
    // The session cookie is issued; the status is 200.
    expect(res.status).toBe(200);
  });

  it("still rejects a wrong password for the desktop app", async () => {
    const token = process.env.ORLAYA_PANEL_GUARD_TOKEN as string;
    const res = await LOGIN(loginRequest("not-the-password", { "user-agent": `OrlayaGuard/${token}` }));
    expect(res.status).toBe(401);
  });

  it("is refused for a request that arrived through a reverse proxy", async () => {
    delete process.env.ORLAYA_PANEL_GUARD;
    delete process.env.ORLAYA_PANEL_GUARD_TOKEN;
    process.env.NINEROUTER_PEER_TOKEN = "peer-token";
    localTrust.setTrustedProxyEnabled(false);
    const res = await LOGIN(
      loginRequest("123456", {
        "x-9r-real-ip": "127.0.0.1",
        "x-9r-peer-token": "peer-token",
        "x-9r-via-proxy": "1",
      })
    );
    expect(res.status).toBe(403);
    const body = await res.json();
    expect(body.code).toBe("default_password_local_only");
  });
});
