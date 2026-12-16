import { describe, it, expect, vi, beforeEach } from "vitest";
import { POST } from "@/server/routes/api/provider-link/session/route";

const getConnection = vi.fn();
const updateConnection = vi.fn();
const getUsage = vi.fn();
const scanCookies = vi.fn();

vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: (...args: any[]) => getConnection(...args),
  updateProviderConnection: (...args: any[]) => updateConnection(...args),
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: vi.fn().mockResolvedValue(null),
}));

vi.mock("@/lib/browserCookies", () => ({
  scanBrowserCookies: (...args: any[]) => scanCookies(...args),
}));

vi.mock("engine/services/usage/u1s1.js", async (importOriginal) => {
  const actual: any = await importOriginal();
  return { ...actual, getU1s1Usage: (...args: any[]) => getUsage(...args) };
});

const SESSION = "eyJhbGciOi.test.sig";

function makeRequest(body: unknown) {
  return new Request("http://127.0.0.1/api/provider-link/session", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  getConnection.mockReset();
  updateConnection.mockReset();
  getUsage.mockReset();
  scanCookies.mockReset();
});

describe("POST /api/provider-link/session", () => {
  it("rejects a missing connectionId", async () => {
    const response = await POST(makeRequest({ provider: "u1s1-cn", session: SESSION }));
    expect(response.status).toBe(400);
    expect((await response.json()).message).toContain("connectionId");
  });

  it("rejects a provider that has no dashboard session", async () => {
    const response = await POST(makeRequest({ connectionId: "c1", provider: "deepseek", session: SESSION }));
    expect(response.status).toBe(400);
    expect((await response.json()).message).toContain("not supported");
  });

  it("rejects an empty session", async () => {
    const response = await POST(makeRequest({ connectionId: "c1", provider: "u1s1-cn", session: "   " }));
    expect(response.status).toBe(400);
  });

  it("returns 404 for an unknown connection", async () => {
    getConnection.mockResolvedValue(null);
    const response = await POST(makeRequest({ connectionId: "missing", provider: "u1s1-cn", session: SESSION }));
    expect(response.status).toBe(404);
  });

  it("refuses a connection owned by another provider", async () => {
    getConnection.mockResolvedValue({ id: "c1", provider: "u1s1", providerSpecificData: {} });
    const response = await POST(makeRequest({ connectionId: "c1", provider: "u1s1-cn", session: SESSION }));
    expect(response.status).toBe(400);
    expect((await response.json()).message).toContain("does not belong");
  });

  it("does not overwrite a working session with an expired one", async () => {
    getConnection.mockResolvedValue({ id: "c1", provider: "u1s1-cn", providerSpecificData: { accessToken: "old" } });
    getUsage.mockResolvedValue({ plan: "u1s1 CN", message: "expired", noteType: "auth" });
    const response = await POST(makeRequest({ connectionId: "c1", provider: "u1s1-cn", session: SESSION }));
    expect(response.status).toBe(400);
    expect(updateConnection).not.toHaveBeenCalled();
  });

  it("stores the verified session, identity metadata, and account email", async () => {
    getConnection.mockResolvedValue({
      id: "c1",
      provider: "u1s1-cn",
      email: null,
      providerSpecificData: { keep: "me" },
    });
    getUsage.mockResolvedValue({
      plan: "u1s1 CN",
      quotas: { "Available Balance": { remaining: 0 } },
      raw: { userId: "u-9", email: "user@example.com" },
    });

    const response = await POST(makeRequest({ connectionId: "c1", provider: "u1s1-cn", session: SESSION }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body.status).toBe("linked");
    expect(body.email).toBe("user@example.com");
    expect(updateConnection).toHaveBeenCalledWith("c1", {
      providerSpecificData: {
        keep: "me",
        accessToken: SESSION,
        u1s1UserId: "u-9",
        u1s1Username: "user",
      },
      email: "user@example.com",
    });
  });

  it("accepts a pasted cookie and stores only the token", async () => {
    getConnection.mockResolvedValue({ id: "c1", provider: "u1s1", email: "a@b.c", providerSpecificData: {} });
    getUsage.mockResolvedValue({ plan: "u1s1", quotas: { "Available Balance": { remaining: 0 } }, raw: {} });

    await POST(makeRequest({ connectionId: "c1", provider: "u1s1", session: `u1s1_session=${SESSION}; u1s1_src=x` }));

    expect(getUsage).toHaveBeenCalledWith({ accessToken: SESSION }, null, "global");
    expect(updateConnection).toHaveBeenCalledWith("c1", {
      providerSpecificData: { accessToken: SESSION },
    });
  });

  it("skips a stale browser cookie and links the next verified session", async () => {
    getConnection.mockResolvedValue({ id: "c1", provider: "u1s1-cn", email: null, providerSpecificData: {} });
    scanCookies.mockReturnValue({
      scannedStores: 2,
      cookies: [
        { browser: "Chrome", profile: "Default", host: ".u1s1app.com", value: "stale-jwt", expiry: null, lastAccessMs: 200 },
        { browser: "Chrome", profile: "Profile 1", host: ".u1s1app.com", value: "live-jwt", expiry: null, lastAccessMs: 100 },
      ],
    });
    getUsage.mockImplementation(async (psd: any) => {
      if (psd.accessToken === "stale-jwt") {
        return { plan: "u1s1 CN", message: "expired", noteType: "auth" };
      }
      return {
        plan: "u1s1 CN",
        quotas: { "Available Balance": { remaining: 5 } },
        raw: { userId: "uid-2", email: "alice@example.com" },
      };
    });

    const response = await POST(makeRequest({ connectionId: "c1", provider: "u1s1-cn", source: "browser" }));
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(body).toEqual({
      status: "linked",
      connectionId: "c1",
      email: "alice@example.com",
      source: "browser",
    });
    expect(updateConnection).toHaveBeenCalledWith("c1", {
      providerSpecificData: {
        accessToken: "live-jwt",
        u1s1UserId: "uid-2",
        u1s1Username: "alice",
        sourceBrowser: "Chrome",
        sourceProfile: "Profile 1",
      },
      email: "alice@example.com",
    });
  });

  it("clears stale sourceBrowser metadata when switching to a manually pasted cookie", async () => {
    getConnection.mockResolvedValue({
      id: "c1",
      provider: "u1s1",
      email: "a@b.c",
      providerSpecificData: { sourceBrowser: "Edge", sourceProfile: "Default" },
    });
    getUsage.mockResolvedValue({ plan: "u1s1", quotas: { "Available Balance": { remaining: 0 } }, raw: {} });

    const response = await POST(makeRequest({ connectionId: "c1", provider: "u1s1", session: SESSION }));
    expect(response.status).toBe(200);
    expect(updateConnection).toHaveBeenCalledWith("c1", {
      providerSpecificData: { accessToken: SESSION },
    });
  });
});
