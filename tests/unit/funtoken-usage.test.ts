/**
 * FunTokenAPI (ai.quqimeng.com) wallet balance, lazy rotating token refresh,
 * browser fallback recovery, and dual-channel daily check-in tests
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("engine/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchMock }));

function makeJwt(claims: Record<string, unknown>) {
  const enc = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${enc({ alg: "HS256", typ: "JWT" })}.${enc(claims)}.sig`;
}

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

describe("getFuntokenUsage & session recovery", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("converts points, frozen_points, total_recharged, and total_consumed to CNY using points_per_yuan", async () => {
    const validJwt = makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, sub: 34, dev: "dev-1" });
    fetchMock.mockResolvedValue(
      jsonResponse({
        ok: true,
        data: {
          points: 483.8277,
          frozen_points: 10,
          total_recharged: 26,
          total_consumed: 25.5,
          points_per_yuan: 10,
          checkin: {
            today_checked: false,
            open: true,
          },
        },
      }),
    );

    const { getFuntokenUsage } = await import("engine/services/usage/funtoken-api.js");
    const usage = await getFuntokenUsage({ accessToken: validJwt }, null);

    expect(usage.plan).toBe("FunTokenAPI");
    expect(Object.keys(usage.quotas || {})).toEqual([
      "Available Balance",
      "Frozen Balance",
      "Total Recharged",
      "Total Consumed",
    ]);
    expect(usage.quotas).toEqual({
      "Available Balance": expect.objectContaining({ total: 48.38277, remaining: 48.38277, currency: "CNY" }),
      "Frozen Balance": expect.objectContaining({ total: 1, remaining: 1, currency: "CNY" }),
      "Total Recharged": expect.objectContaining({ total: 2.6, remaining: 2.6, currency: "CNY" }),
      "Total Consumed": expect.objectContaining({ total: 2.55, remaining: 2.55, currency: "CNY" }),
    });
    expect(usage.raw).toMatchObject({ canCheckin: true, checkedInToday: false, checkinDisabled: false });

    // First attempt prefers the client channel (omits X-Client-Version)
    const callHeaders = fetchMock.mock.calls[0][1].headers;
    expect(callHeaders["X-Client-Id"]).toBe("dev-1");
    expect(callHeaders["X-Client-Version"]).toBeUndefined();
  });

  it("lazily refreshes an expiring 2h accessToken via single-flight lock and returns updatedCredentials", async () => {
    const staleJwt = makeJwt({ exp: Math.floor(Date.now() / 1000) + 60, sub: 34, dev: "dev-1" });
    const freshJwt = makeJwt({ exp: Math.floor(Date.now() / 1000) + 7200, sub: 34, dev: "dev-1" });

    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/auth/refresh")) {
        return jsonResponse({ ok: true, access_token: freshJwt, refresh_token: "rt-rotated" });
      }
      return jsonResponse({
        ok: true,
        data: {
          points: 12,
          frozen_points: 0,
          total_consumed: 1,
          points_per_yuan: 1,
          checkin: { today_checked: true, open: true },
        },
      });
    });

    const { getFuntokenUsage } = await import("engine/services/usage/funtoken-api.js");
    const [r1, r2] = await Promise.all([
      getFuntokenUsage({ accessToken: staleJwt, refreshToken: "rt-old", funtokenDeviceId: "dev-1" }, null),
      getFuntokenUsage({ accessToken: staleJwt, refreshToken: "rt-old", funtokenDeviceId: "dev-1" }, null),
    ]);

    const refreshCalls = fetchMock.mock.calls.filter(([u]: [string]) => u.endsWith("/v1/auth/refresh"));
    expect(refreshCalls).toHaveLength(1);
    expect(r1.updatedCredentials).toEqual({
      accessToken: freshJwt,
      refreshToken: "rt-rotated",
      funtokenDeviceId: "dev-1",
    });
    expect(r2.raw?.checkedInToday).toBe(true);
  });

  it("recovers from browser storage fallback when stored refresh_token was rotated by another tab", async () => {
    const expiredJwt = makeJwt({ exp: Math.floor(Date.now() / 1000) - 10, sub: 34 });
    const recoveredJwt = makeJwt({ exp: Math.floor(Date.now() / 1000) + 7200, sub: 34, dev: "dev-browser" });

    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/auth/refresh")) {
        return jsonResponse({ ok: false, message: "refresh token rotated" }, 401);
      }
      return jsonResponse({
        ok: true,
        data: {
          points: 5,
          frozen_points: 0,
          total_consumed: 0,
          points_per_yuan: 1,
          checkin: { today_checked: false, open: false, closed_message: "本月还没有充值，充值任意金额（不低于 5 元）后，本月内可随时签到。" },
        },
      });
    });

    const fallbackScanSession = vi.fn(() => ({
      accessToken: recoveredJwt,
      refreshToken: "rt-browser-latest",
      deviceId: "dev-browser",
      userId: "34",
    }));

    const { getFuntokenUsage } = await import("engine/services/usage/funtoken-api.js");
    const usage = await getFuntokenUsage(
      { accessToken: expiredJwt, refreshToken: "rt-stale", funtokenUserId: "34" },
      null,
      { fallbackScanSession },
    );

    expect(fallbackScanSession).toHaveBeenCalledWith("34");
    expect(usage.updatedCredentials).toEqual({
      accessToken: recoveredJwt,
      refreshToken: "rt-browser-latest",
      funtokenDeviceId: "dev-browser",
    });
    expect(usage.raw).toMatchObject({
      canCheckin: false,
      checkedInToday: false,
      checkinDisabled: true,
      checkinDisabledReason: "本月还没有充值，充值任意金额（不低于 5 元）后，本月内可随时签到。",
    });
  });

  it("queries GET /v1/user/balance via apiKey when no browser session is configured", async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        is_active: true,
        remaining: 99.9,
        balance: 99.9,
        frozen: 5.4,
        total: 105.3,
        currency: "POINTS",
        unit: "积分",
        balance_cny: 99.9,
        points: 99.9,
        frozen_points: 5.4,
        points_per_yuan: 1,
        total_recharged: 100,
        total_consumed: 0.1,
      }),
    );

    const { getFuntokenUsage } = await import("engine/services/usage/funtoken-api.js");
    const usage = await getFuntokenUsage({}, null, { apiKey: "sk-fun-test-123" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("https://ai.quqimeng.com/v1/user/balance");
    expect(fetchMock.mock.calls[0][1].headers).toEqual({
      Accept: "application/json",
      Authorization: "Bearer sk-fun-test-123",
    });
    expect(usage.noteType).toBe("credentials");
    expect(usage.message).toBeUndefined();
    expect(usage.quotas).toEqual({
      "Available Balance": expect.objectContaining({ total: 99.9, remaining: 99.9, currency: "CNY" }),
      "Frozen Balance": expect.objectContaining({ total: 5.4, remaining: 5.4, currency: "CNY" }),
      "Total Recharged": expect.objectContaining({ total: 100, remaining: 100, currency: "CNY" }),
      "Total Consumed": expect.objectContaining({ total: 0.1, remaining: 0.1, currency: "CNY" }),
    });
  });

  it("falls back to GET /v1/user/balance with apiKey when session credentials expire", async () => {
    const expiredJwt = makeJwt({ exp: Math.floor(Date.now() / 1000) - 60, sub: 34 });
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/auth/refresh")) {
        return jsonResponse({ ok: false, message: "refresh token expired" }, 401);
      }
      if (url.endsWith("/v1/user/balance")) {
        return jsonResponse({
          points: 250,
          frozen_points: 10,
          points_per_yuan: 10,
          total_recharged: 300,
          total_consumed: 50,
        });
      }
      return jsonResponse({ ok: false, message: "unauthorized" }, 401);
    });

    const { getFuntokenUsage } = await import("engine/services/usage/funtoken-api.js");
    const usage = await getFuntokenUsage(
      { accessToken: expiredJwt, refreshToken: "rt-expired" },
      null,
      { apiKey: "sk-fun-live" },
    );

    expect(usage.noteType).toBe("auth");
    expect(usage.message).toBeUndefined();
    expect(usage.quotas).toEqual({
      "Available Balance": expect.objectContaining({ total: 25, remaining: 25, currency: "CNY" }),
      "Frozen Balance": expect.objectContaining({ total: 1, remaining: 1, currency: "CNY" }),
      "Total Recharged": expect.objectContaining({ total: 30, remaining: 30, currency: "CNY" }),
      "Total Consumed": expect.objectContaining({ total: 5, remaining: 5, currency: "CNY" }),
    });
  });

  it("falls back to /v1/user/balance for amounts when /v1/billing/balance fails softly", async () => {
    const validJwt = makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, sub: 34 });
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/v1/billing/balance")) {
        return jsonResponse({ ok: false, message: "billing temporarily busy" }, 502);
      }
      if (url.endsWith("/v1/billing/checkin/status")) {
        return jsonResponse({ ok: true, data: { today_checked: false, open: true } });
      }
      if (url.endsWith("/v1/user/balance")) {
        return jsonResponse({
          balance_cny: 18.5,
          frozen: 1.5,
          points_per_yuan: 1,
          total_recharged: 20,
          total_consumed: 0,
        });
      }
      return jsonResponse({}, 404);
    });

    const { getFuntokenUsage } = await import("engine/services/usage/funtoken-api.js");
    const usage = await getFuntokenUsage({ accessToken: validJwt }, null, { apiKey: "sk-fun-live" });

    expect(usage.quotas).toEqual({
      "Available Balance": expect.objectContaining({ total: 18.5, remaining: 18.5, currency: "CNY" }),
      "Frozen Balance": expect.objectContaining({ total: 1.5, remaining: 1.5, currency: "CNY" }),
      "Total Recharged": expect.objectContaining({ total: 20, remaining: 20, currency: "CNY" }),
      "Total Consumed": expect.objectContaining({ total: 0, remaining: 0, currency: "CNY" }),
    });
    expect(usage.raw).toMatchObject({ canCheckin: true, checkedInToday: false });
  });

  it("reports credentials error cleanly without making network calls when neither session nor apiKey is present", async () => {
    const { getFuntokenUsage } = await import("engine/services/usage/funtoken-api.js");
    const usage = await getFuntokenUsage({}, null, {});

    expect(fetchMock).not.toHaveBeenCalled();
    expect(usage.noteType).toBe("credentials");
    expect(usage.quotas).toBeUndefined();
    expect(usage.message).toContain("not configured");
  });
});

describe("checkinFuntoken dual-channel fallback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it("falls back to console-1 when the client channel is rejected during POST /v1/billing/checkin", async () => {
    const validJwt = makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, sub: 34, dev: "dev-1" });
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: { today_checked: false, open: true } }))
      .mockResolvedValueOnce(jsonResponse({ ok: false, message: "client channel disabled" }, 403))
      .mockResolvedValueOnce(jsonResponse({ ok: true, data: { points: 0.1 } }));

    const { checkinFuntoken } = await import("engine/services/usage/funtoken-api.js");
    const res = await checkinFuntoken({ accessToken: validJwt }, null);

    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(fetchMock.mock.calls[1][1].headers["X-Client-Version"]).toBeUndefined();
    expect(fetchMock.mock.calls[2][1].headers["X-Client-Version"]).toBe("console-1");
  });

  it("skips POST when today_checked is already true", async () => {
    const validJwt = makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, sub: 34 });
    fetchMock.mockResolvedValueOnce(jsonResponse({ ok: true, data: { today_checked: true, open: true } }));

    const { checkinFuntoken } = await import("engine/services/usage/funtoken-api.js");
    const res = await checkinFuntoken({ accessToken: validJwt }, null);

    expect(res).toEqual({ ok: true, alreadyCheckedIn: true, message: "Checked in today" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("marks checkinDisabled when open is false without sending POST", async () => {
    const validJwt = makeJwt({ exp: Math.floor(Date.now() / 1000) + 3600, sub: 34 });
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        ok: true,
        data: {
          today_checked: false,
          open: false,
          closed_reason: "recharge_required",
          closed_message: "本月还没有充值，充值任意金额（不低于 5 元）后，本月内可随时签到。",
        },
      }),
    );

    const { checkinFuntoken } = await import("engine/services/usage/funtoken-api.js");
    const res = await checkinFuntoken({ accessToken: validJwt }, null);

    expect(res.ok).toBe(false);
    expect(res.checkinDisabled).toBe(true);
    expect(res.message).toContain("本月还没有充值");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
