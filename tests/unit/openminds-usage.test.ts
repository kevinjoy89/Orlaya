/**
 * OpenMinds (openminds.one) wallet, Astra balance, and /claim daily top-up checks
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("engine/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchMock }));

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function makeJwt(claims: Record<string, unknown>) {
  const enc = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${enc({ alg: "HS256", typ: "JWT" })}.${enc(claims)}.sig`;
}

const STATUS_AVAILABLE = {
  enabled: true,
  target_usd: 200,
  balance: 197.62,
  claimed_today: false,
  claimed_amount: 0,
  available: 2.38,
  used_today: 2.38,
  email: "user@example.com",
  astra: {
    enabled: true,
    mode: "balance",
    base_usd: 5,
    ratio: 0.25,
    earned: 5.59,
    used: 0,
    left: 5.59,
    today_used: 0,
    since: "2026-12-07",
  },
};

const STATUS_CLAIMED = {
  ...STATUS_AVAILABLE,
  balance: 200,
  claimed_today: true,
  claimed_amount: 200,
  available: 0,
};

const STATUS_FULL_UNCLAIMED = {
  ...STATUS_AVAILABLE,
  balance: 200,
  claimed_today: false,
  claimed_amount: 0,
  available: 0,
};

describe("OpenMinds usage and /claim service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("asks for the dashboard token when none is configured", async () => {
    const { getOpenMindsUsage } = await import("engine/services/usage/openminds.js");
    const usage = await getOpenMindsUsage({}, null);
    expect(usage.noteType).toBe("credentials");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports expired credentials distinctly from unreachable APIs", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "unauthorized" }, 401));
    const { getOpenMindsUsage } = await import("engine/services/usage/openminds.js");
    const usage = await getOpenMindsUsage(
      {
        accessToken: "jwt-expired",
        lastCheckinDate: "2026-12-06",
        lastCheckinOk: false,
      },
      null,
    );
    expect(usage.noteType).toBe("auth");
    expect(usage.raw?.lastCheckinDate).toBe("2026-12-06");
  });

  it("maps main daily balance and cumulative Astra balance as dual USD credit rows", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/claim/api/status")) return jsonResponse(STATUS_AVAILABLE);
      return jsonResponse({}, 404);
    });
    const { getOpenMindsUsage } = await import("engine/services/usage/openminds.js");
    const usage = await getOpenMindsUsage({ accessToken: "jwt-live" }, null);

    expect(Object.keys(usage.quotas || {})).toEqual([
      "Available Balance",
      "Astra Balance",
    ]);
    expect(usage.quotas?.["Available Balance"]).toMatchObject({
      remaining: 197.62,
      total: 197.62,
      isCreditBalance: true,
      currency: "USD",
    });
    expect(usage.quotas?.["Astra Balance"]).toMatchObject({
      remaining: 5.59,
      total: 5.59,
      isCreditBalance: true,
      currency: "USD",
    });
    expect(usage.raw?.canCheckin).toBe(true);
    expect(usage.raw?.checkedInToday).toBe(false);
    expect(usage.raw?.email).toBe("user@example.com");
  });

  it("keeps today unlocked when balance is already full so later spend can refill", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/claim/api/status")) return jsonResponse(STATUS_FULL_UNCLAIMED);
      return jsonResponse({}, 404);
    });
    const { getOpenMindsUsage } = await import("engine/services/usage/openminds.js");
    const usage = await getOpenMindsUsage({ accessToken: "jwt-live" }, null);

    expect(usage.raw?.canCheckin).toBe(false);
    expect(usage.raw?.checkedInToday).toBe(false);
    expect(usage.raw?.lastCheckinDate).toBeNull();
    expect(usage.raw?.checkinUnavailableReason).toBe(
      "Balance is already full; spend some quota first",
    );
  });

  it("falls back to /api/v1/auth/me when /claim/api/status fails transiently", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/claim/api/status")) return jsonResponse({ error: "bad gateway" }, 502);
      if (url.includes("/api/v1/auth/me")) {
        return jsonResponse({
          code: 0,
          message: "success",
          data: { id: 2863, email: "user@example.com", balance: 150.5 },
        });
      }
      return jsonResponse({}, 404);
    });
    const { getOpenMindsUsage } = await import("engine/services/usage/openminds.js");
    const usage = await getOpenMindsUsage({ accessToken: "jwt-live" }, null);

    expect(usage.quotas?.["Available Balance"]?.remaining).toBe(150.5);
    expect(usage.raw?.canCheckin).toBe(false);
    expect(usage.raw?.checkinStatusError).toBe("bad gateway");
  });

  it("claims daily refill via POST /claim/api/daily when available >= 0.01", async () => {
    fetchMock.mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes("/claim/api/status")) return jsonResponse(STATUS_AVAILABLE);
      if (url.includes("/claim/api/daily") && init?.method === "POST") {
        return jsonResponse({ amount: 2.38 });
      }
      return jsonResponse({}, 404);
    });
    const { checkinOpenMinds } = await import("engine/services/usage/openminds.js");
    const result = await checkinOpenMinds({ accessToken: "jwt-live" }, null);

    expect(result.ok).toBe(true);
    expect(result.amount).toBe(2.38);
    expect(result.alreadyCheckedIn).toBe(false);
  });

  it("skips POST /claim/api/daily and returns balanceFull when available < 0.01", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/claim/api/status")) return jsonResponse(STATUS_FULL_UNCLAIMED);
      return jsonResponse({}, 404);
    });
    const { checkinOpenMinds } = await import("engine/services/usage/openminds.js");
    const result = await checkinOpenMinds({ accessToken: "jwt-live" }, null);

    expect(result.ok).toBe(false);
    expect(result.balanceFull).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("skips POST when claimed_today is already true", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/claim/api/status")) return jsonResponse(STATUS_CLAIMED);
      return jsonResponse({}, 404);
    });
    const { checkinOpenMinds } = await import("engine/services/usage/openminds.js");
    const result = await checkinOpenMinds({ accessToken: "jwt-live" }, null);

    expect(result.ok).toBe(true);
    expect(result.alreadyCheckedIn).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("refreshes expiring JWT via /api/v1/auth/refresh before querying /claim", async () => {
    const expiredJwt = makeJwt({ user_id: 2863, exp: Math.floor(Date.now() / 1000) - 60 });
    const freshJwt = makeJwt({ user_id: 2863, exp: Math.floor(Date.now() / 1000) + 3600 });

    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/v1/auth/refresh")) {
        return jsonResponse({ code: 0, data: { access_token: freshJwt, refresh_token: "rt-new" } });
      }
      if (url.includes("/claim/api/status")) {
        return jsonResponse(STATUS_AVAILABLE);
      }
      return jsonResponse({}, 404);
    });

    const { getOpenMindsUsage } = await import("engine/services/usage/openminds.js");
    const usage = await getOpenMindsUsage(
      { accessToken: expiredJwt, refreshToken: "rt-old", openmindsUserId: "2863" },
      null,
    );

    expect(usage.quotas?.["Available Balance"]?.remaining).toBe(197.62);
    expect(usage.updatedCredentials).toEqual({
      accessToken: freshJwt,
      refreshToken: "rt-new",
    });
  });

  it("selects only active OpenAI-group API keys and skips keys bound to other platforms", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        code: 0,
        data: {
          items: [
            { id: 1, key: "sk-claude-key", status: "active", group: { platform: "anthropic" } },
            { id: 2, key: "sk-inactive-openai", status: "inactive", group: { platform: "openai" } },
            { id: 3, key: "sk-codex-openai", status: "active", group: { platform: "openai" } },
          ],
        },
      }),
    );

    const { fetchOpenMindsActiveApiKey } = await import("engine/services/usage/openminds.js");
    const key = await fetchOpenMindsActiveApiKey("jwt-live", null);

    expect(key).toBe("sk-codex-openai");
  });
});
