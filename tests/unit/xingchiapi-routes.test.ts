/**
 * Route-level checks for XingchiAPI browser token linking, usage noteType preservation,
 * and concurrent check-in writeback guards
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnectionById: vi.fn(),
  getProviderConnections: vi.fn(),
  createProviderConnection: vi.fn(),
  updateProviderConnection: vi.fn(),
  findDashboardToken: vi.fn(),
  findDashboardTokens: vi.fn(),
  getUsageForProvider: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
  checkinXingchiapi: vi.fn(),
  fetchXingchiapiProfile: vi.fn(),
  fetchXingchiapiActiveApiKey: vi.fn(),
}));

vi.mock("engine/index.js", () => ({}));
vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: mocks.getProviderConnectionById,
  getProviderConnections: mocks.getProviderConnections,
  createProviderConnection: mocks.createProviderConnection,
  updateProviderConnection: mocks.updateProviderConnection,
}));
vi.mock("@/lib/providerLinkStorage", () => ({
  findDashboardToken: mocks.findDashboardToken,
  findDashboardTokens: mocks.findDashboardTokens,
}));
vi.mock("engine/services/usage.js", () => ({
  getUsageForProvider: mocks.getUsageForProvider,
}));
vi.mock("engine/services/usage/xingchiapi.js", () => ({
  checkinXingchiapi: mocks.checkinXingchiapi,
  fetchXingchiapiProfile: mocks.fetchXingchiapiProfile,
  fetchXingchiapiActiveApiKey: mocks.fetchXingchiapiActiveApiKey,
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
}));

describe("POST /api/provider-link/browser", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findDashboardToken.mockReturnValue({ token: "jwt-new", scannedDirs: 1 });
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [
        {
          token: "jwt-new",
          expiry: 1_900_000_000,
          mtimeMs: 1000,
          isAuthKey: true,
          browser: "Browser",
          profile: "Default",
          claims: {},
        },
      ],
    });
    mocks.fetchXingchiapiProfile.mockResolvedValue({
      ok: true,
      balance: 100,
      frozenBalance: 0,
      dedicatedBalance: 0,
    });
    mocks.fetchXingchiapiActiveApiKey.mockResolvedValue(null);
    mocks.updateProviderConnection.mockResolvedValue({});
  });

  it("writes the recovered token to the explicitly requested connectionId", async () => {
    const conn2 = {
      id: "conn-2",
      provider: "xingchiapi",
      isActive: true,
      providerSpecificData: { customKey: "keep", lastCheckinDate: "2026-11-26" },
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn2);

    const { POST } = await import("@/server/routes/api/provider-link/browser/route");
    const res = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "conn-2", provider: "xingchiapi" }),
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "linked", connectionId: "conn-2" });
    expect(mocks.getProviderConnections).toHaveBeenCalledWith({ provider: "xingchiapi" });
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("conn-2", {
      providerSpecificData: {
        customKey: "keep",
        accessToken: "jwt-new",
        lastCheckinDate: null,
        lastCheckinMessage: null,
        lastCheckinOk: null,
      },
    });
  });

  it("rejects mismatched provider ids", async () => {
    mocks.getProviderConnectionById.mockResolvedValue({ id: "conn-other", provider: "openai" });

    const { POST } = await import("@/server/routes/api/provider-link/browser/route");
    const res = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "conn-other" }),
      }),
    );

    expect(res.status).toBe(400);
    expect(mocks.findDashboardToken).not.toHaveBeenCalled();
  });

  it("returns multiple sanitized candidates without exposing raw JWTs when >= 2 live accounts exist", async () => {
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "conn-1",
      provider: "xingchiapi",
      name: "Key 1",
      isActive: true,
      providerSpecificData: {},
    });
    mocks.getProviderConnections.mockResolvedValue([
      {
        id: "conn-1",
        provider: "xingchiapi",
        name: "Key 1",
        isActive: true,
        providerSpecificData: {},
      },
    ]);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 2,
      warning: "macOS denied access to Safari website data",
      tokens: [
        { token: "jwt-alice", expiry: 1_900_000_000, mtimeMs: 2000, isAuthKey: true, browser: "Chrome", profile: "Default", claims: {} },
        { token: "jwt-bob", expiry: 1_900_000_000, mtimeMs: 1000, isAuthKey: true, browser: "Safari", profile: "Default", claims: {} },
        { token: "jwt-stale", expiry: 1_900_000_000, mtimeMs: 500, isAuthKey: true, browser: "Edge", profile: "Default", claims: {} },
      ],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "jwt-alice") {
        return { ok: true, userId: "101", email: "alice@example.com", username: "Alice", balance: 3400, frozenBalance: 0, dedicatedBalance: 0 };
      }
      if (token === "jwt-bob") {
        return { ok: true, userId: "202", email: "bob@example.com", username: "Bob", balance: 120.5, frozenBalance: 5, dedicatedBalance: 0 };
      }
      return { ok: false, authError: true, balance: 0, frozenBalance: 0, dedicatedBalance: 0 };
    });

    const { POST } = await import("@/server/routes/api/provider-link/browser/route");
    const res = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "conn-1", provider: "xingchiapi" }),
      }),
    );

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("multiple");
    expect(body.connectionId).toBe("conn-1");
    expect(body.warning).toBe("macOS denied access to Safari website data");
    expect(body.candidates).toEqual([
      {
        fingerprint: expect.any(String),
        username: "alice@example.com",
        source: "Chrome · Default",
        balance: 3400,
        linked: false,
      },
      {
        fingerprint: expect.any(String),
        username: "bob@example.com",
        source: "Safari · Default",
        balance: 120.5,
        linked: false,
      },
    ]);
    // Raw JWT strings must never leak in candidate listings
    expect(JSON.stringify(body)).not.toContain("jwt-alice");
    expect(JSON.stringify(body)).not.toContain("jwt-bob");
  });

  it("uses full email as display username and persists connection email when available", async () => {
    const conn1 = {
      id: "conn-1",
      provider: "xingchiapi",
      name: "Key 1",
      isActive: true,
      providerSpecificData: {},
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn1);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [
        { token: "jwt-kevin", expiry: 1_900_000_000, mtimeMs: 2000, isAuthKey: true, browser: "Chrome", profile: "Default", claims: {} },
      ],
    });
    mocks.fetchXingchiapiProfile.mockResolvedValue({
      ok: true,
      userId: "303",
      email: "kevinjoy89@126.com",
      username: "",
      balance: 3400,
      frozenBalance: 0,
      dedicatedBalance: 0,
    });

    const { POST } = await import("@/server/routes/api/provider-link/browser/route");
    const res = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "conn-1", provider: "xingchiapi" }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("conn-1", {
      email: "kevinjoy89@126.com",
      providerSpecificData: {
        accessToken: "jwt-kevin",
        xingchiUserId: "303",
        xingchiUsername: "kevinjoy89@126.com",
        lastCheckinDate: null,
        lastCheckinMessage: null,
        lastCheckinOk: null,
      },
    });
  });

  it("imports selected browser accounts as switchable connections without duplicating matched slots", async () => {
    const conn1 = {
      id: "conn-1",
      provider: "xingchiapi",
      name: "Key 1",
      isActive: true,
      providerSpecificData: {},
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn1);
    mocks.getProviderConnections.mockResolvedValue([conn1]);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 2,
      tokens: [
        { token: "jwt-alice", expiry: 1_900_000_000, mtimeMs: 2000, isAuthKey: true, browser: "Chrome", profile: "Default", claims: {} },
        { token: "jwt-bob", expiry: 1_900_000_000, mtimeMs: 1000, isAuthKey: true, browser: "Edge", profile: "Default", claims: {} },
      ],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "jwt-alice") {
        return { ok: true, userId: "101", email: "alice@example.com", username: "Alice", balance: 3400, frozenBalance: 0, dedicatedBalance: 0 };
      }
      return { ok: true, userId: "202", email: "bob@example.com", username: "Bob", balance: 120.5, frozenBalance: 0, dedicatedBalance: 0 };
    });
    mocks.createProviderConnection.mockResolvedValue({ id: "conn-2" });

    const { POST } = await import("@/server/routes/api/provider-link/browser/route");
    const first = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "conn-1", provider: "xingchiapi" }),
      }),
    );
    const { candidates } = await first.json();
    const fingerprints = candidates.map((c: any) => c.fingerprint);

    const imported = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connectionId: "conn-1",
          provider: "xingchiapi",
          action: "import_accounts",
          fingerprints,
        }),
      }),
    );

    expect(imported.status).toBe(200);
    expect(await imported.json()).toEqual({
      status: "imported",
      connectionIds: ["conn-1", "conn-2"],
      primaryConnectionId: "conn-1",
    });
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("conn-1", {
      email: "alice@example.com",
      providerSpecificData: {
        accessToken: "jwt-alice",
        xingchiUserId: "101",
        xingchiUsername: "alice@example.com",
        lastCheckinDate: null,
        lastCheckinMessage: null,
        lastCheckinOk: null,
      },
    });
    expect(mocks.createProviderConnection).toHaveBeenCalledWith({
      provider: "xingchiapi",
      authType: "apikey",
      apiKey: "",
      name: "bob@example.com",
      email: "bob@example.com",
      isActive: true,
      allowOverwrite: false,
      providerSpecificData: {
        accessToken: "jwt-bob",
        xingchiUserId: "202",
        xingchiUsername: "bob@example.com",
        quotaOnly: true,
        lastCheckinDate: null,
        lastCheckinMessage: null,
        lastCheckinOk: null,
      },
    });
  });

  it("links a chosen candidate fingerprint to the target connectionId", async () => {
    const conn1 = {
      id: "conn-1",
      provider: "xingchiapi",
      name: "Key 1",
      isActive: true,
      providerSpecificData: {},
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn1);
    mocks.getProviderConnections.mockResolvedValue([conn1]);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 2,
      tokens: [
        { token: "jwt-alice", expiry: 1_900_000_000, mtimeMs: 2000, isAuthKey: true, browser: "Chrome", profile: "Default", claims: {} },
        { token: "jwt-bob", expiry: 1_900_000_000, mtimeMs: 1000, isAuthKey: true, browser: "Edge", profile: "Default", claims: {} },
      ],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "jwt-alice") {
        return { ok: true, userId: "101", email: "alice@example.com", username: "Alice", balance: 3400, frozenBalance: 0, dedicatedBalance: 0 };
      }
      return { ok: true, userId: "202", email: "bob@example.com", username: "Bob", balance: 120.5, frozenBalance: 0, dedicatedBalance: 0 };
    });

    const { POST } = await import("@/server/routes/api/provider-link/browser/route");
    const discovery = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "conn-1", provider: "xingchiapi" }),
      }),
    );
    const { candidates } = await discovery.json();
    const bobFp = candidates.find((c: any) => c.username === "bob@example.com").fingerprint;

    const linked = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "conn-1", provider: "xingchiapi", fingerprint: bobFp }),
      }),
    );

    expect(linked.status).toBe(200);
    expect(await linked.json()).toEqual({ status: "linked", connectionId: "conn-1" });
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("conn-1", {
      email: "bob@example.com",
      providerSpecificData: {
        accessToken: "jwt-bob",
        xingchiUserId: "202",
        xingchiUsername: "bob@example.com",
        lastCheckinDate: null,
        lastCheckinMessage: null,
        lastCheckinOk: null,
      },
    });
  });

  it("refreshes an expired candidate via refreshToken and persists both accessToken and refreshToken", async () => {
    const conn1 = {
      id: "conn-1",
      provider: "xingchiapi",
      name: "568123016",
      isActive: true,
      providerSpecificData: {},
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn1);
    mocks.getProviderConnections.mockResolvedValue([conn1]);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [
        {
          token: "jwt-expired",
          refreshToken: "rt-browser",
          expiry: 1_700_000_000,
          mtimeMs: 2000,
          isAuthKey: true,
          browser: "Safari",
          profile: "Default",
          claims: { userId: "90142" },
        },
      ],
    });
    mocks.fetchXingchiapiProfile.mockResolvedValue({
      ok: true,
      userId: "90142",
      email: "568123016@qq.com",
      username: "568123016",
      balance: 200,
      frozenBalance: 0,
      dedicatedBalance: 0,
      updatedCredentials: {
        accessToken: "jwt-refreshed",
        refreshToken: "rt-rotated",
      },
    });

    const { POST } = await import("@/server/routes/api/provider-link/browser/route");
    const res = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "conn-1", provider: "xingchiapi" }),
      }),
    );

    expect(res.status).toBe(200);
    expect(mocks.fetchXingchiapiProfile).toHaveBeenCalledWith(
      {
        accessToken: "jwt-expired",
        refreshToken: "rt-browser",
        userId: "90142",
      },
      null,
    );
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("conn-1", {
      email: "568123016@qq.com",
      providerSpecificData: {
        accessToken: "jwt-refreshed",
        refreshToken: "rt-rotated",
        xingchiUserId: "90142",
        xingchiUsername: "568123016@qq.com",
        lastCheckinDate: null,
        lastCheckinMessage: null,
        lastCheckinOk: null,
      },
    });
  });
});

describe("GET /api/usage/[connectionId]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("preserves explicit non-English noteType returned by xingchiapi usage", async () => {
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "conn-1",
      provider: "xingchiapi",
      authType: "apikey",
      providerSpecificData: {},
    });
    mocks.getUsageForProvider.mockResolvedValue({
      plan: "星驰API",
      message: "网页登录令牌已失效，请重新获取。",
      noteType: "auth",
      raw: { lastCheckinDate: "2026-11-27", lastCheckinOk: false },
    });

    const { GET } = await import("@/server/routes/api/usage/[connectionId]/route");
    const res = await GET(new Request("http://localhost/api/usage/conn-1"), {
      params: Promise.resolve({ connectionId: "conn-1" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.noteType).toBe("auth");
    expect(body.raw?.lastCheckinOk).toBe(false);
  });

  it("backfills full email on legacy xingchiapi connections during usage refresh", async () => {
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "conn-xc-legacy",
      provider: "xingchiapi",
      authType: "apikey",
      name: "kevinjoy89",
      email: null,
      providerSpecificData: { accessToken: "jwt", xingchiUsername: "kevinjoy89" },
    });
    mocks.getUsageForProvider.mockResolvedValue({
      plan: "星驰API",
      quotas: { "Available Balance": { remaining: 120 } },
      raw: { email: "kevinjoy89@126.com", username: "kevinjoy89" },
    });

    const { GET } = await import("@/server/routes/api/usage/[connectionId]/route");
    const res = await GET(new Request("http://localhost/api/usage/conn-xc-legacy"), {
      params: Promise.resolve({ connectionId: "conn-xc-legacy" }),
    });

    expect(res.status).toBe(200);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("conn-xc-legacy", {
      email: "kevinjoy89@126.com",
    });
  });

  it("persists refreshed xingchiapi credentials on usage query without exposing them in JSON", async () => {
    const conn = {
      id: "conn-xc-refresh",
      provider: "xingchiapi",
      authType: "apikey",
      email: "568123016@qq.com",
      providerSpecificData: {
        accessToken: "jwt-old",
        refreshToken: "rt-old",
        xingchiUserId: "90142",
      },
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn);
    mocks.getUsageForProvider.mockResolvedValue({
      plan: "星驰API",
      quotas: { "Available Balance": { remaining: 250 } },
      raw: { email: "568123016@qq.com", username: "568123016" },
      updatedCredentials: {
        accessToken: "jwt-new",
        refreshToken: "rt-new",
      },
    });

    const { GET } = await import("@/server/routes/api/usage/[connectionId]/route");
    const res = await GET(new Request("http://localhost/api/usage/conn-xc-refresh"), {
      params: Promise.resolve({ connectionId: "conn-xc-refresh" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.updatedCredentials).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("jwt-new");
    expect(JSON.stringify(body)).not.toContain("rt-new");
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("conn-xc-refresh", {
      providerSpecificData: {
        accessToken: "jwt-new",
        refreshToken: "rt-new",
        xingchiUserId: "90142",
      },
    });
  });
});

describe("POST /api/usage/[connectionId]/checkin", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("does not record an old token authError after a newer token was linked mid-flight", async () => {
    let calls = 0;
    mocks.getProviderConnectionById.mockImplementation(async () => {
      calls += 1;
      return calls === 1
        ? { id: "conn-1", provider: "xingchiapi", providerSpecificData: { accessToken: "old-jwt" } }
        : { id: "conn-1", provider: "xingchiapi", providerSpecificData: { accessToken: "new-jwt" } };
    });
    mocks.checkinXingchiapi.mockResolvedValue({ ok: false, authError: true, message: "令牌已失效" });

    const { POST } = await import("@/server/routes/api/usage/[connectionId]/checkin/route");
    const res = await POST(new Request("http://localhost/api/usage/conn-1/checkin", { method: "POST" }), {
      params: Promise.resolve({ connectionId: "conn-1" }),
    });

    expect(res.status).toBe(401);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("returns 200 and records check-in when alreadyCheckedIn is reported", async () => {
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "conn-1",
      provider: "xingchiapi",
      providerSpecificData: { accessToken: "jwt" },
    });
    mocks.checkinXingchiapi.mockResolvedValue({
      ok: true,
      alreadyCheckedIn: true,
      message: "already checked in today",
    });

    const { POST } = await import("@/server/routes/api/usage/[connectionId]/checkin/route");
    const res = await POST(new Request("http://localhost/api/usage/conn-1/checkin", { method: "POST" }), {
      params: Promise.resolve({ connectionId: "conn-1" }),
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, alreadyCheckedIn: true });
    expect(mocks.updateProviderConnection).toHaveBeenCalledTimes(1);
  });
});

describe("XingchiAPI check-in UI state & account status", () => {
  it("enables check-in button only when GET status confirmed canCheckin=true", async () => {
    const { getXingchiapiCheckinUiState, getQuotaAccountStatus, getConnectionLabel } = await import(
      "@/panel/pages/dashboard/usage/components/ProviderLimits/utils.ts"
    );

    // XingchiAPI hides key names and prioritizes full email over derived username
    expect(
      getConnectionLabel({
        id: "c1",
        provider: "xingchiapi",
        name: "Key 1",
        email: "kevinjoy89@126.com",
        providerSpecificData: { xingchiUsername: "Kevin" },
      }),
    ).toBe("kevinjoy89@126.com");
    expect(
      getConnectionLabel({
        id: "c2",
        provider: "xingchiapi",
        name: "Key 1",
        email: "kevinjoy89@126.com",
        providerSpecificData: {},
      }),
    ).toBe("kevinjoy89@126.com");
    expect(
      getConnectionLabel({
        id: "c2b",
        provider: "xingchiapi",
        name: "Key 1",
        providerSpecificData: { xingchiUsername: "WEY" },
      }),
    ).toBe("WEY");
    expect(
      getConnectionLabel({
        id: "c3",
        provider: "xingchiapi",
        name: "Key 1",
        providerSpecificData: {},
      }),
    ).toBeNull();
    expect(
      getConnectionLabel({
        id: "c4",
        provider: "openai",
        name: "Key 1",
        email: "user@example.com",
      }),
    ).toBe("Key 1");

    const eligible = getXingchiapiCheckinUiState(false, {
      quotas: [{ name: "Available Balance", total: 10, isCreditBalance: true, currency: "USD" }],
      noteType: "none",
      raw: { canCheckin: true, checkedInToday: false },
    });
    expect(eligible.canCheckin).toBe(true);
    expect(eligible.checkedInToday).toBe(false);

    // noteType="none" or nested raw wrapper must still preserve checkedInToday=true
    const alreadyDoneWithNoneNote = getXingchiapiCheckinUiState(false, {
      quotas: [{ name: "Available Balance", total: 10, isCreditBalance: true, currency: "USD" }],
      noteType: "none",
      raw: { canCheckin: false, checkedInToday: true, lastCheckinMessage: "already checked in today" },
    });
    expect(alreadyDoneWithNoneNote.canCheckin).toBe(false);
    expect(alreadyDoneWithNoneNote.checkedInToday).toBe(true);
    expect(alreadyDoneWithNoneNote.tooltip).toBe("Checked in today");

    const nestedDone = getXingchiapiCheckinUiState(false, {
      quotas: [{ name: "Available Balance", total: 10, isCreditBalance: true, currency: "USD" }],
      noteType: "none",
      raw: { raw: { canCheckin: false, checkedInToday: true } } as any,
    });
    expect(nestedDone.checkedInToday).toBe(true);
    expect(nestedDone.tooltip).toBe("Checked in today");

    const unavailableOnFailure = getXingchiapiCheckinUiState(false, {
      quotas: [{ name: "Available Balance", total: 10, isCreditBalance: true, currency: "USD" }],
      noteType: "unavailable",
      raw: {},
    });
    expect(unavailableOnFailure.canCheckin).toBe(false);
    expect(unavailableOnFailure.checkedInToday).toBe(false);
    expect(unavailableOnFailure.tooltip).toBe("Check-in unavailable");

    const statusErr = getXingchiapiCheckinUiState(false, {
      quotas: [{ name: "Available Balance", total: 10, isCreditBalance: true, currency: "USD" }],
      raw: { canCheckin: false, checkinStatusError: "service busy" },
    });
    expect(statusErr.canCheckin).toBe(false);
    expect(statusErr.checkedInToday).toBe(false);

    const status = getQuotaAccountStatus(
      { id: "conn-1", provider: "xingchiapi", isActive: true },
      {
        quotas: [
          { name: "Available Balance", total: 0, remaining: 0, isCreditBalance: true, currency: "USD" },
          { id: "frozen_balance", name: "Frozen Balance", total: 5, remaining: 5, isCreditBalance: true, currency: "USD" },
          { name: "Dedicated Balance", total: 8, remaining: 8, isCreditBalance: true, currency: "USD" },
        ],
      },
      null,
    );
    expect(status.tone).toBe("ok");
  });
});
