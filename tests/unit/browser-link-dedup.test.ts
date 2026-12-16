import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnectionById: vi.fn(),
  getProviderConnections: vi.fn(),
  updateProviderConnection: vi.fn(),
  createProviderConnection: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
  findDashboardTokens: vi.fn(),
  findDashboardToken: vi.fn(),
  findBrowserSessions: vi.fn(),
  fetchXingchiapiProfile: vi.fn(),
  fetchXingchiapiActiveApiKey: vi.fn(),
  fetchFuntokenProfile: vi.fn(),
  fetchU1s1Profile: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: mocks.getProviderConnectionById,
  getProviderConnections: mocks.getProviderConnections,
  updateProviderConnection: mocks.updateProviderConnection,
  createProviderConnection: mocks.createProviderConnection,
}));

vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
}));

vi.mock("@/lib/providerLinkStorage", () => ({
  findDashboardTokens: mocks.findDashboardTokens,
  findDashboardToken: mocks.findDashboardToken,
  findBrowserSessions: mocks.findBrowserSessions,
}));

vi.mock("engine/services/usage/xingchiapi.js", () => ({
  fetchXingchiapiProfile: mocks.fetchXingchiapiProfile,
  fetchXingchiapiActiveApiKey: mocks.fetchXingchiapiActiveApiKey,
}));

vi.mock("engine/services/usage/funtoken-api.js", () => ({
  fetchFuntokenProfile: mocks.fetchFuntokenProfile,
}));

vi.mock("engine/services/usage/u1s1.js", () => ({
  fetchU1s1Profile: mocks.fetchU1s1Profile,
}));

import { POST } from "@/server/routes/api/provider-link/browser/route";

function makeRequest(body: Record<string, unknown>) {
  return new Request("http://localhost/api/provider-link/browser", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function makeCandidate(token: string) {
  return {
    token,
    expiry: null,
    mtimeMs: 0,
    isAuthKey: true,
    browser: "Chrome",
    profile: "Default",
    claims: {},
  };
}

describe("browser-link account deduplication", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.resolveConnectionProxyConfig.mockResolvedValue(null);
    mocks.fetchXingchiapiActiveApiKey.mockResolvedValue(null);
    mocks.updateProviderConnection.mockImplementation(async (id, data) => ({ id, ...data }));
    let createdSeq = 100;
    mocks.createProviderConnection.mockImplementation(async (data) => ({
      id: `created-${createdSeq++}`,
      ...data,
    }));
  });

  it("updates existing expired or legacy connections in place instead of creating duplicates", async () => {
    const existingConnections = [
      {
        id: "conn-1",
        provider: "xingchiapi",
        name: "WEY",
        apiKey: "sk-wey-old",
        isActive: true,
        providerSpecificData: { accessToken: "old-expired-wey" },
      },
      {
        id: "conn-2",
        provider: "xingchiapi",
        name: "568123016",
        apiKey: "sk-568-old",
        isActive: true,
        providerSpecificData: { xingchiUserId: 9001, accessToken: "old-expired-568" },
      },
      {
        id: "conn-3",
        provider: "xingchiapi",
        name: "kevinjoy89",
        apiKey: "sk-kevin-old",
        isActive: true,
        providerSpecificData: {
          xingchiUserId: "535",
          xingchiUsername: "kevinjoy89",
          accessToken: "old-expired-kevin",
        },
      },
    ];

    mocks.getProviderConnectionById.mockImplementation(async (id: string) =>
      existingConnections.find((c) => c.id === id) || null,
    );
    mocks.getProviderConnections.mockResolvedValue(existingConnections);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [
        makeCandidate("new-tok-kevin"),
        makeCandidate("new-tok-wey"),
        makeCandidate("new-tok-568"),
      ],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "new-tok-kevin") {
        return { ok: true, userId: "535", username: "kevinjoy89", balance: 100 };
      }
      if (token === "new-tok-wey") {
        return { ok: true, userId: "30921", username: "WEY", balance: 4200 };
      }
      if (token === "new-tok-568") {
        return { ok: true, userId: "9001", username: "568123016", balance: 0 };
      }
      return { ok: false, authError: true };
    });

    const res = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-1",
        action: "import_accounts",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.status).toBe("imported");
    expect(data.connectionIds).toEqual(["conn-3", "conn-1", "conn-2"]);
    expect(mocks.createProviderConnection).not.toHaveBeenCalled();

    expect(mocks.updateProviderConnection).toHaveBeenCalledTimes(3);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-3",
      expect.objectContaining({
        providerSpecificData: expect.objectContaining({
          accessToken: "new-tok-kevin",
          xingchiUserId: "535",
          xingchiUsername: "kevinjoy89",
        }),
      }),
    );
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-1",
      expect.objectContaining({
        providerSpecificData: expect.objectContaining({
          accessToken: "new-tok-wey",
          xingchiUserId: "30921",
          xingchiUsername: "WEY",
        }),
      }),
    );
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-2",
      expect.objectContaining({
        providerSpecificData: expect.objectContaining({
          accessToken: "new-tok-568",
          xingchiUserId: "9001",
          xingchiUsername: "568123016",
        }),
      }),
    );
  });

  it("matches manual key-only connections with custom names via newly fetched apiKey", async () => {
    const existingConnections = [
      {
        id: "conn-manual",
        provider: "xingchiapi",
        name: "My Production Star Key",
        apiKey: "sk-prod-wey",
        isActive: true,
        providerSpecificData: {},
      },
    ];

    mocks.getProviderConnectionById.mockImplementation(async (id: string) =>
      existingConnections.find((c) => c.id === id) || null,
    );
    mocks.getProviderConnections.mockResolvedValue(existingConnections);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [makeCandidate("tok-kevin"), makeCandidate("tok-wey")],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "tok-kevin") {
        return { ok: true, userId: "535", username: "kevinjoy89", balance: 10 };
      }
      return { ok: true, userId: "30921", username: "WEY", balance: 99 };
    });
    mocks.fetchXingchiapiActiveApiKey.mockImplementation(async (token: string) =>
      token === "tok-wey" ? "sk-prod-wey" : "sk-kevin-fresh",
    );

    const res = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-manual",
        action: "import_accounts",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.status).toBe("imported");
    expect(mocks.fetchXingchiapiActiveApiKey).toHaveBeenCalledTimes(2);
    expect(mocks.updateProviderConnection).toHaveBeenCalledTimes(1);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-manual",
      expect.objectContaining({
        apiKey: "sk-prod-wey",
        providerSpecificData: expect.objectContaining({
          xingchiUserId: "30921",
          xingchiUsername: "WEY",
        }),
      }),
    );
    expect(mocks.createProviderConnection).toHaveBeenCalledTimes(1);
    expect(mocks.createProviderConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "kevinjoy89",
        apiKey: "sk-kevin-fresh",
      }),
    );
  });

  it("does not overwrite a bound clicked connection when importing brand-new accounts", async () => {
    const existingConnections = [
      {
        id: "conn-wey",
        provider: "xingchiapi",
        name: "WEY",
        apiKey: "sk-wey",
        isActive: true,
        providerSpecificData: { xingchiUserId: "30921", xingchiUsername: "WEY" },
      },
    ];

    mocks.getProviderConnectionById.mockResolvedValue(existingConnections[0]);
    mocks.getProviderConnections.mockResolvedValue(existingConnections);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [makeCandidate("tok-alice"), makeCandidate("tok-bob")],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "tok-alice") {
        return { ok: true, userId: "701", username: "Alice", balance: 5 };
      }
      return { ok: true, userId: "702", username: "Bob", balance: 6 };
    });

    const res = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-wey",
        action: "import_accounts",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.status).toBe("imported");
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
    expect(mocks.createProviderConnection).toHaveBeenCalledTimes(2);
  });

  it("still reuses an unlinked placeholder Key 1 slot for the first new imported account", async () => {
    const existingConnections = [
      {
        id: "conn-placeholder",
        provider: "xingchiapi",
        name: "Key 1",
        apiKey: "",
        isActive: true,
        providerSpecificData: {},
      },
    ];

    mocks.getProviderConnectionById.mockResolvedValue(existingConnections[0]);
    mocks.getProviderConnections.mockResolvedValue(existingConnections);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [makeCandidate("tok-alice"), makeCandidate("tok-bob")],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "tok-alice") {
        return { ok: true, userId: "701", username: "Alice", balance: 5 };
      }
      return { ok: true, userId: "702", username: "Bob", balance: 6 };
    });

    const res = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-placeholder",
        action: "import_accounts",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.status).toBe("imported");
    expect(mocks.updateProviderConnection).toHaveBeenCalledTimes(1);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-placeholder",
      expect.objectContaining({
        providerSpecificData: expect.objectContaining({ xingchiUserId: "701" }),
      }),
    );
    expect(mocks.createProviderConnection).toHaveBeenCalledTimes(1);
    expect(mocks.createProviderConnection).toHaveBeenCalledWith(
      expect.objectContaining({ name: "Bob" }),
    );
  });

  it("never merges distinct accounts sharing the same username or email local part", async () => {
    const xingchiExisting = [
      {
        id: "conn-alice-101",
        provider: "xingchiapi",
        name: "Alice",
        apiKey: "sk-alice-101",
        isActive: true,
        providerSpecificData: { xingchiUserId: "101", xingchiUsername: "Alice" },
      },
    ];
    mocks.getProviderConnectionById.mockResolvedValue(xingchiExisting[0]);
    mocks.getProviderConnections.mockResolvedValue(xingchiExisting);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [makeCandidate("tok-alice-202"), makeCandidate("tok-charlie")],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "tok-alice-202") {
        return { ok: true, userId: "202", username: "Alice", balance: 1 };
      }
      return { ok: true, userId: "303", username: "Charlie", balance: 2 };
    });

    const xRes = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-alice-101",
        action: "import_accounts",
      }),
    );
    expect(xRes.status).toBe(200);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
    expect(mocks.createProviderConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "Alice (202)",
        providerSpecificData: expect.objectContaining({ xingchiUserId: "202" }),
      }),
    );

    vi.clearAllMocks();
    mocks.resolveConnectionProxyConfig.mockResolvedValue(null);
    mocks.createProviderConnection.mockResolvedValue({ id: "created-gmail" });
    const u1Existing = [
      {
        id: "conn-u1-126",
        provider: "u1s1-cn",
        name: "kevinjoy89@126.com",
        email: "kevinjoy89@126.com",
        apiKey: "sk-126",
        isActive: true,
        providerSpecificData: { u1s1Username: "kevinjoy89@126.com" },
      },
    ];
    mocks.getProviderConnectionById.mockResolvedValue(u1Existing[0]);
    mocks.getProviderConnections.mockResolvedValue(u1Existing);
    mocks.findBrowserSessions.mockReturnValue({
      scannedDirs: 1,
      tokens: [makeCandidate("tok-gmail"), makeCandidate("tok-other")],
    });
    mocks.fetchU1s1Profile.mockImplementation(async (token: string) => {
      if (token === "tok-gmail") {
        return {
          ok: true,
          userId: "666",
          username: "kevinjoy89",
          email: "kevinjoy89@gmail.com",
          apiKey: "sk-gmail",
          balance: 0,
        };
      }
      return {
        ok: true,
        userId: "777",
        username: "other",
        email: "other@example.com",
        apiKey: "sk-other",
        balance: 0,
      };
    });

    const uRes = await POST(
      makeRequest({
        provider: "u1s1-cn",
        connectionId: "conn-u1-126",
        action: "import_accounts",
      }),
    );
    expect(uRes.status).toBe(200);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
    expect(mocks.createProviderConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "kevinjoy89@gmail.com",
        email: "kevinjoy89@gmail.com",
      }),
    );
  });

  it("routes single surviving account from multi-token scan to its matching connection", async () => {
    const existingConnections = [
      {
        id: "conn-wey",
        provider: "xingchiapi",
        name: "WEY",
        apiKey: "sk-wey",
        isActive: true,
        providerSpecificData: { xingchiUserId: "30921", xingchiUsername: "WEY" },
      },
      {
        id: "conn-kevin",
        provider: "xingchiapi",
        name: "kevinjoy89",
        apiKey: "sk-kevin-old",
        isActive: true,
        providerSpecificData: {
          xingchiUserId: "535",
          xingchiUsername: "kevinjoy89",
          accessToken: "expired-tok",
        },
      },
    ];

    mocks.getProviderConnectionById.mockImplementation(async (id: string) =>
      existingConnections.find((c) => c.id === id) || null,
    );
    mocks.getProviderConnections.mockResolvedValue(existingConnections);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [makeCandidate("tok-expired"), makeCandidate("tok-live-kevin")],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "tok-live-kevin") {
        return { ok: true, userId: "535", username: "kevinjoy89", balance: 88 };
      }
      return { ok: false, authError: true };
    });

    const res = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-wey",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({ status: "linked", connectionId: "conn-kevin" });
    expect(mocks.createProviderConnection).not.toHaveBeenCalled();
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-kevin",
      expect.objectContaining({
        providerSpecificData: expect.objectContaining({
          accessToken: "tok-live-kevin",
          xingchiUserId: "535",
        }),
      }),
    );
  });

  it("creates a new connection when single surviving account does not match bound clicked connection", async () => {
    const existingConnections = [
      {
        id: "conn-wey",
        provider: "xingchiapi",
        name: "WEY",
        apiKey: "sk-wey",
        isActive: true,
        providerSpecificData: { xingchiUserId: "30921", xingchiUsername: "WEY" },
      },
    ];

    mocks.getProviderConnectionById.mockResolvedValue(existingConnections[0]);
    mocks.getProviderConnections.mockResolvedValue(existingConnections);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [makeCandidate("tok-expired"), makeCandidate("tok-brand-new")],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "tok-brand-new") {
        return { ok: true, userId: "999", username: "BrandNew", balance: 12 };
      }
      return { ok: false, authError: true };
    });

    const res = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-wey",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.status).toBe("linked");
    expect(data.connectionId).toBe("created-100");
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
    expect(mocks.createProviderConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "BrandNew",
        providerSpecificData: expect.objectContaining({ xingchiUserId: "999" }),
      }),
    );
  });

  it("prevents weaker name signals from claiming a connection already matched by strong userId", async () => {
    const existingConnections = [
      {
        id: "conn-1",
        provider: "xingchiapi",
        name: "Shared",
        apiKey: "sk-bob",
        isActive: true,
        providerSpecificData: { xingchiUserId: "202" },
      },
    ];

    mocks.getProviderConnectionById.mockResolvedValue(existingConnections[0]);
    mocks.getProviderConnections.mockResolvedValue(existingConnections);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [makeCandidate("tok-shared-new"), makeCandidate("tok-bob-202")],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "tok-shared-new") {
        return { ok: true, userId: "101", username: "Shared", balance: 1 };
      }
      return { ok: true, userId: "202", username: "Bob", balance: 2 };
    });

    const res = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-1",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data.status).toBe("multiple");
    expect(data.candidates).toEqual([
      expect.objectContaining({ username: "Shared", linked: false }),
      expect.objectContaining({ username: "Bob", linked: true }),
    ]);
  });

  it("displays full emails on xingchiapi and upgrades legacy local-part connections in place", async () => {
    const existingConnections = [
      {
        id: "conn-126",
        provider: "xingchiapi",
        name: "kevinjoy89",
        email: null,
        apiKey: "sk-126",
        isActive: true,
        providerSpecificData: {
          accessToken: "expired-126",
          xingchiUsername: "kevinjoy89",
        },
      },
    ];

    mocks.getProviderConnectionById.mockResolvedValue(existingConnections[0]);
    mocks.getProviderConnections.mockResolvedValue(existingConnections);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [makeCandidate("tok-126")],
    });
    mocks.fetchXingchiapiProfile.mockResolvedValue({
      ok: true,
      userId: "535",
      email: "kevinjoy89@126.com",
      username: "kevinjoy89",
      balance: 899,
    });

    const singleRes = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-126",
      }),
    );
    expect(singleRes.status).toBe(200);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-126",
      expect.objectContaining({
        email: "kevinjoy89@126.com",
        providerSpecificData: expect.objectContaining({
          xingchiUserId: "535",
          xingchiUsername: "kevinjoy89@126.com",
        }),
      }),
    );

    vi.clearAllMocks();
    mocks.resolveConnectionProxyConfig.mockResolvedValue(null);
    mocks.fetchXingchiapiActiveApiKey.mockResolvedValue(null);
    mocks.createProviderConnection.mockResolvedValue({ id: "created-qq" });
    const multiExisting = [
      {
        id: "conn-126",
        provider: "xingchiapi",
        name: "kevinjoy89@126.com",
        email: "kevinjoy89@126.com",
        apiKey: "sk-126",
        isActive: true,
        providerSpecificData: {
          xingchiUserId: "535",
          xingchiUsername: "kevinjoy89@126.com",
        },
      },
    ];
    mocks.getProviderConnectionById.mockResolvedValue(multiExisting[0]);
    mocks.getProviderConnections.mockResolvedValue(multiExisting);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [makeCandidate("tok-126"), makeCandidate("tok-gmail")],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "tok-126") {
        return {
          ok: true,
          userId: "535",
          email: "kevinjoy89@126.com",
          username: "kevinjoy89",
          balance: 899,
        };
      }
      return {
        ok: true,
        userId: "536",
        email: "kevinjoy89@gmail.com",
        username: "kevinjoy89",
        balance: 100,
      };
    });

    const multiRes = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-126",
        action: "import_accounts",
      }),
    );
    expect(multiRes.status).toBe(200);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-126",
      expect.objectContaining({
        email: "kevinjoy89@126.com",
      }),
    );
    expect(mocks.createProviderConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "kevinjoy89@gmail.com",
        email: "kevinjoy89@gmail.com",
        providerSpecificData: expect.objectContaining({
          xingchiUserId: "536",
          xingchiUsername: "kevinjoy89@gmail.com",
        }),
      }),
    );
  });

  it("does not overwrite an expired bound connection when a single-token scan finds a different existing account", async () => {
    const existingConnections = [
      {
        id: "conn-kevin",
        provider: "xingchiapi",
        name: "kevinjoy89",
        email: "kevinjoy89@126.com",
        apiKey: "sk-kevin",
        isActive: true,
        providerSpecificData: {
          xingchiUserId: "535",
          xingchiUsername: "kevinjoy89@126.com",
          accessToken: "old-tok-kevin",
        },
      },
      {
        id: "conn-wey",
        provider: "xingchiapi",
        name: "WEY",
        email: "wey@example.com",
        apiKey: "sk-wey",
        isActive: true,
        providerSpecificData: {
          xingchiUserId: "30921",
          xingchiUsername: "wey@example.com",
          accessToken: "expired-tok-wey",
        },
      },
      {
        id: "conn-568",
        provider: "xingchiapi",
        name: "568123016",
        email: "568123016@qq.com",
        apiKey: "sk-568",
        isActive: true,
        providerSpecificData: {
          xingchiUserId: "9001",
          xingchiUsername: "568123016@qq.com",
          accessToken: "old-tok-568",
        },
      },
    ];

    mocks.getProviderConnectionById.mockImplementation(async (id: string) =>
      existingConnections.find((c) => c.id === id) || null,
    );
    mocks.getProviderConnections.mockResolvedValue(existingConnections);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [makeCandidate("fresh-tok-kevin")],
    });
    mocks.fetchXingchiapiProfile.mockResolvedValue({
      ok: true,
      userId: "535",
      email: "kevinjoy89@126.com",
      username: "kevinjoy89",
      balance: 4599.99,
    });
    mocks.fetchXingchiapiActiveApiKey.mockResolvedValue("sk-kevin");

    const res = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-wey",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({ status: "linked", connectionId: "conn-kevin" });
    expect(mocks.createProviderConnection).not.toHaveBeenCalled();
    expect(mocks.updateProviderConnection).toHaveBeenCalledTimes(1);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-kevin",
      expect.objectContaining({
        email: "kevinjoy89@126.com",
        providerSpecificData: expect.objectContaining({
          accessToken: "fresh-tok-kevin",
          xingchiUserId: "535",
        }),
      }),
    );
  });

  it("creates a new connection instead of overwriting a bound card when a single-token scan finds an unknown account", async () => {
    const existingConnections = [
      {
        id: "conn-wey",
        provider: "xingchiapi",
        name: "WEY",
        email: "wey@example.com",
        apiKey: "sk-wey",
        isActive: true,
        providerSpecificData: {
          xingchiUserId: "30921",
          xingchiUsername: "wey@example.com",
          accessToken: "expired-tok-wey",
        },
      },
    ];

    mocks.getProviderConnectionById.mockResolvedValue(existingConnections[0]);
    mocks.getProviderConnections.mockResolvedValue(existingConnections);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 1,
      tokens: [makeCandidate("tok-brand-new")],
    });
    mocks.fetchXingchiapiProfile.mockResolvedValue({
      ok: true,
      userId: "999",
      email: "brandnew@example.com",
      username: "BrandNew",
      balance: 20,
    });

    const res = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-wey",
      }),
    );
    const data = await res.json();

    expect(res.status).toBe(200);
    expect(data).toEqual({ status: "linked", connectionId: "created-100" });
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
    expect(mocks.createProviderConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        name: "brandnew@example.com",
        email: "brandnew@example.com",
        providerSpecificData: expect.objectContaining({ xingchiUserId: "999" }),
      }),
    );
  });

  it("rejects linking a chosen fingerprint onto a different bound card or duplicating an already linked account", async () => {
    const existingConnections = [
      {
        id: "conn-kevin",
        provider: "xingchiapi",
        name: "kevinjoy89",
        email: "kevinjoy89@126.com",
        apiKey: "sk-kevin",
        isActive: true,
        providerSpecificData: {
          xingchiUserId: "535",
          xingchiUsername: "kevinjoy89@126.com",
          accessToken: "old-tok-kevin",
        },
      },
      {
        id: "conn-wey",
        provider: "xingchiapi",
        name: "WEY",
        email: "wey@example.com",
        apiKey: "sk-wey",
        isActive: true,
        providerSpecificData: {
          xingchiUserId: "30921",
          xingchiUsername: "wey@example.com",
          accessToken: "expired-tok-wey",
        },
      },
    ];

    mocks.getProviderConnectionById.mockImplementation(async (id: string) =>
      existingConnections.find((c) => c.id === id) || null,
    );
    mocks.getProviderConnections.mockResolvedValue(existingConnections);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 2,
      tokens: [makeCandidate("tok-kevin"), makeCandidate("tok-brand-new")],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "tok-kevin") {
        return {
          ok: true,
          userId: "535",
          email: "kevinjoy89@126.com",
          username: "kevinjoy89",
          balance: 4599.99,
        };
      }
      return {
        ok: true,
        userId: "999",
        email: "brandnew@example.com",
        username: "BrandNew",
        balance: 10,
      };
    });

    const discoveryRes = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-wey",
      }),
    );
    const discoveryData = await discoveryRes.json();
    const kevinFp = discoveryData.candidates.find(
      (c: any) => c.username === "kevinjoy89@126.com",
    ).fingerprint;
    const brandNewFp = discoveryData.candidates.find(
      (c: any) => c.username === "brandnew@example.com",
    ).fingerprint;

    const dupRes = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-wey",
        fingerprint: kevinFp,
      }),
    );
    expect(dupRes.status).toBe(409);
    expect((await dupRes.json()).error).toContain("already linked to another connection");

    const overwriteRes = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-wey",
        fingerprint: brandNewFp,
      }),
    );
    expect(overwriteRes.status).toBe(409);
    expect((await overwriteRes.json()).error).toContain("already linked to a different account");
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
    expect(mocks.createProviderConnection).not.toHaveBeenCalled();
  });

  it("allows linking a chosen fingerprint onto its own matching bound connection", async () => {
    const existingConnections = [
      {
        id: "conn-wey",
        provider: "xingchiapi",
        name: "WEY",
        email: "wey@example.com",
        apiKey: "sk-wey",
        isActive: true,
        providerSpecificData: {
          xingchiUserId: "30921",
          xingchiUsername: "wey@example.com",
          accessToken: "expired-tok-wey",
        },
      },
    ];

    mocks.getProviderConnectionById.mockResolvedValue(existingConnections[0]);
    mocks.getProviderConnections.mockResolvedValue(existingConnections);
    mocks.findDashboardTokens.mockReturnValue({
      scannedDirs: 2,
      tokens: [makeCandidate("tok-wey-new"), makeCandidate("tok-other")],
    });
    mocks.fetchXingchiapiProfile.mockImplementation(async (token: string) => {
      if (token === "tok-wey-new") {
        return {
          ok: true,
          userId: "30921",
          email: "wey@example.com",
          username: "WEY",
          balance: 4200,
        };
      }
      return {
        ok: true,
        userId: "999",
        email: "other@example.com",
        username: "Other",
        balance: 5,
      };
    });

    const discoveryRes = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-wey",
      }),
    );
    const discoveryData = await discoveryRes.json();
    const weyFp = discoveryData.candidates.find(
      (c: any) => c.username === "wey@example.com",
    ).fingerprint;

    const linkedRes = await POST(
      makeRequest({
        provider: "xingchiapi",
        connectionId: "conn-wey",
        fingerprint: weyFp,
      }),
    );
    expect(linkedRes.status).toBe(200);
    expect(await linkedRes.json()).toEqual({ status: "linked", connectionId: "conn-wey" });
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-wey",
      expect.objectContaining({
        email: "wey@example.com",
        providerSpecificData: expect.objectContaining({
          accessToken: "tok-wey-new",
          xingchiUserId: "30921",
        }),
      }),
    );
  });
});
