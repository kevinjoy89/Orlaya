/**
 * Route-level, browser link, free-channel pricing, and UI state tests for OpenMinds
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getProviderConnectionById: vi.fn(),
  getProviderConnections: vi.fn(),
  createProviderConnection: vi.fn(),
  updateProviderConnection: vi.fn(),
  findBrowserSessions: vi.fn(),
  findDashboardToken: vi.fn(),
  findDashboardTokens: vi.fn(),
  getUsageForProvider: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
  checkinOpenMinds: vi.fn(),
  fetchOpenMindsProfile: vi.fn(),
  fetchOpenMindsActiveApiKey: vi.fn(),
}));

vi.mock("engine/index.js", () => ({}));
vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: mocks.getProviderConnectionById,
  getProviderConnections: mocks.getProviderConnections,
  createProviderConnection: mocks.createProviderConnection,
  updateProviderConnection: mocks.updateProviderConnection,
}));
vi.mock("@/lib/providerLinkStorage", () => ({
  findBrowserSessions: mocks.findBrowserSessions,
  findDashboardToken: mocks.findDashboardToken,
  findDashboardTokens: mocks.findDashboardTokens,
}));
vi.mock("engine/services/usage.js", () => ({
  getUsageForProvider: mocks.getUsageForProvider,
}));
vi.mock("engine/services/usage/openminds.js", () => ({
  checkinOpenMinds: mocks.checkinOpenMinds,
  fetchOpenMindsProfile: mocks.fetchOpenMindsProfile,
  fetchOpenMindsActiveApiKey: mocks.fetchOpenMindsActiveApiKey,
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
}));

describe("OpenMinds routes and integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.findBrowserSessions.mockReturnValue({
      scannedDirs: 1,
      tokens: [
        {
          token: "om-jwt",
          refreshToken: "om-rt",
          expiry: 1_900_000_000,
          mtimeMs: 1000,
          isAuthKey: true,
          browser: "Chrome",
          profile: "Default",
          claims: { userId: "2863", email: "user@example.com" },
        },
      ],
    });
    mocks.fetchOpenMindsProfile.mockResolvedValue({
      ok: true,
      userId: "2863",
      email: "user@example.com",
      username: "",
      balance: 197.62,
      frozenBalance: 0,
      dedicatedBalance: 0,
    });
    mocks.fetchOpenMindsActiveApiKey.mockResolvedValue("sk-codex-live");
    mocks.updateProviderConnection.mockResolvedValue({});
  });

  it("links OpenMinds browser session and imports active OpenAI-group API key", async () => {
    const conn = {
      id: "conn-om-1",
      provider: "openminds",
      isActive: true,
      providerSpecificData: { quotaOnly: true },
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn);
    mocks.getProviderConnections.mockResolvedValue([conn]);

    const { POST } = await import("@/server/routes/api/provider-link/browser/route");
    const res = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "conn-om-1", provider: "openminds" }),
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "linked", connectionId: "conn-om-1" });
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-om-1",
      expect.objectContaining({
        apiKey: "sk-codex-live",
        email: "user@example.com",
        providerSpecificData: expect.objectContaining({
          accessToken: "om-jwt",
          refreshToken: "om-rt",
          openmindsUserId: "2863",
          openmindsUsername: "user@example.com",
        }),
      }),
    );
  });

  it("handles POST /api/usage/[connectionId]/checkin without locking today when balance is full", async () => {
    const conn = {
      id: "conn-om-1",
      provider: "openminds",
      isActive: true,
      providerSpecificData: { accessToken: "om-jwt", openmindsUserId: "2863" },
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn);
    mocks.checkinOpenMinds.mockResolvedValue({
      ok: false,
      balanceFull: true,
      message: "Balance is already full; spend some quota first",
    });

    const { POST } = await import("@/server/routes/api/usage/[connectionId]/checkin/route");
    const res = await POST(
      new Request("http://localhost/api/usage/conn-om-1/checkin", { method: "POST" }),
      { params: Promise.resolve({ connectionId: "conn-om-1" }) },
    );

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.balanceFull).toBe(true);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("records today on POST /api/usage/[connectionId]/checkin when daily claim succeeds", async () => {
    const conn = {
      id: "conn-om-1",
      provider: "openminds",
      isActive: true,
      providerSpecificData: { accessToken: "om-jwt", openmindsUserId: "2863" },
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn);
    mocks.checkinOpenMinds.mockResolvedValue({
      ok: true,
      amount: 2.38,
      message: "Claimed $2.38",
      alreadyCheckedIn: false,
    });

    const { POST } = await import("@/server/routes/api/usage/[connectionId]/checkin/route");
    const res = await POST(
      new Request("http://localhost/api/usage/conn-om-1/checkin", { method: "POST" }),
      { params: Promise.resolve({ connectionId: "conn-om-1" }) },
    );

    expect(res.status).toBe(200);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(
      "conn-om-1",
      expect.objectContaining({
        providerSpecificData: expect.objectContaining({
          lastCheckinOk: true,
          lastCheckinMessage: "Claimed $2.38",
        }),
      }),
    );
  });

  it("treats OpenMinds as a known zero-cost channel in pricing resolution", async () => {
    const { resolveKnownFreeUsageRate, ZERO_PRICING } = await import("engine/providers/pricing.js");
    expect(resolveKnownFreeUsageRate("openminds", "gpt-6.1-sol")).toEqual({
      rates: ZERO_PRICING,
      currency: "USD",
      source: "provider:openminds:free",
      model: "gpt-6.1-sol",
    });
  });

  it("surfaces balance-full reason in check-in UI state without marking today claimed", async () => {
    const { getXingchiapiCheckinUiState } = await import(
      "@/panel/pages/dashboard/usage/components/ProviderLimits/utils"
    );
    const ui = getXingchiapiCheckinUiState(false, {
      raw: {
        canCheckin: false,
        checkedInToday: false,
        checkinUnavailableReason: "Balance is already full; spend some quota first",
      },
    } as any);

    expect(ui.canCheckin).toBe(false);
    expect(ui.checkedInToday).toBe(false);
    expect(ui.footerStatusText).toBe("Balance is already full; spend some quota first");
  });
});
