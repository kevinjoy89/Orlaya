/**
 * 星驰API wallet and check-in.
 *
 * Balances are read from /api/v1/auth/me (balance, frozen_balance,
 * dedicated_balance in USD) and check-in availability is queried via
 * GET /api/v1/user/checkin before allowing or performing POST /api/v1/user/checkin.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("engine/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchMock }));

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body, text: async () => JSON.stringify(body) };
}

function makeJwt(claims: Record<string, unknown>) {
  const enc = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${enc({ alg: "HS256", typ: "JWT" })}.${enc(claims)}.sig`;
}

const ME_PAYLOAD = {
  code: 0,
  message: "success",
  data: {
    id: 42,
    balance: 12.5,
    frozen_balance: 1.25,
    dedicated_balance: 8.75,
  },
};

const CHECKIN_CAN_CLAIM_PAYLOAD = {
  code: 0,
  message: "success",
  data: {
    checked_in: false,
    can_checkin: true,
  },
};

const CHECKIN_ALREADY_DONE_PAYLOAD = {
  code: 0,
  message: "success",
  data: {
    checked_in: true,
    can_checkin: false,
  },
};

describe("getXingchiapiUsage", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.resetModules(); });

  it("asks for the dashboard token when none is configured", async () => {
    const { getXingchiapiUsage } = await import("engine/services/usage/xingchiapi.js");
    const usage = await getXingchiapiUsage({}, null);
    expect(usage.noteType).toBe("credentials");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("reports an expired token distinctly from an unreachable API", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/v1/auth/me")) {
        return jsonResponse({ code: "UNAUTHORIZED", message: "expired" }, 401);
      }
      return jsonResponse({ code: "UNAUTHORIZED", message: "expired" }, 401);
    });
    const { getXingchiapiUsage } = await import("engine/services/usage/xingchiapi.js");
    const usage = await getXingchiapiUsage(
      { accessToken: "jwt", lastCheckinDate: "2026-11-27", lastCheckinMessage: "失效", lastCheckinOk: false },
      null,
    );
    expect(usage.noteType).toBe("auth");
    expect(usage.raw?.lastCheckinDate).toBe("2026-11-27");
    expect(usage.raw?.lastCheckinOk).toBe(false);
    expect(usage.raw?.canCheckin).toBe(false);
  });

  it("maps balance, frozen_balance, and dedicated_balance to USD credit balance rows", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/v1/auth/me")) return jsonResponse(ME_PAYLOAD);
      if (url.includes("/api/v1/user/checkin")) return jsonResponse(CHECKIN_CAN_CLAIM_PAYLOAD);
      return jsonResponse({}, 404);
    });
    const { getXingchiapiUsage } = await import("engine/services/usage/xingchiapi.js");
    const usage = await getXingchiapiUsage({ accessToken: "jwt" }, null);

    expect(Object.keys(usage.quotas || {})).toEqual([
      "Available Balance",
      "Frozen Balance",
      "Dedicated Balance",
    ]);

    expect(usage.quotas?.["Available Balance"]).toEqual({
      used: 0,
      total: 12.5,
      remaining: 12.5,
      remainingPercentage: 100,
      resetAt: null,
      unlimited: false,
      isCreditBalance: true,
      currency: "USD",
    });
    expect(usage.quotas?.["Frozen Balance"]).toMatchObject({
      total: 1.25,
      remaining: 1.25,
      isCreditBalance: true,
      currency: "USD",
    });
    expect(usage.quotas?.["Dedicated Balance"]).toMatchObject({
      total: 8.75,
      remaining: 8.75,
      isCreditBalance: true,
      currency: "USD",
    });
    expect(usage.raw?.canCheckin).toBe(true);
    expect(usage.raw?.checkedInToday).toBe(false);
  });

  it("sends the dashboard-shaped headers to /api/v1/auth/me and GET /api/v1/user/checkin", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/v1/auth/me")) return jsonResponse(ME_PAYLOAD);
      return jsonResponse(CHECKIN_CAN_CLAIM_PAYLOAD);
    });
    const { getXingchiapiUsage } = await import("engine/services/usage/xingchiapi.js");
    await getXingchiapiUsage({ accessToken: "jwt" }, null);

    const urls = fetchMock.mock.calls.map(([u, init]) => ({ url: String(u), method: init.method, headers: init.headers }));
    expect(urls).toHaveLength(2);
    expect(urls.some((c) => c.url === "https://xingchiapi.com/api/v1/auth/me" && c.method === "GET")).toBe(true);
    expect(urls.some((c) => c.url === "https://xingchiapi.com/api/v1/user/checkin" && c.method === "GET")).toBe(true);
    for (const call of urls) {
      expect(call.headers.Authorization).toBe("Bearer jwt");
      expect(call.headers["x-user-ui-request"]).toBe("1");
      expect(call.headers.Referer).toBe("https://xingchiapi.com/dashboard");
    }
  });

  it("marks checkedInToday=true and canCheckin=false when GET /api/v1/user/checkin says already checked in", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/v1/auth/me")) return jsonResponse(ME_PAYLOAD);
      return jsonResponse(CHECKIN_ALREADY_DONE_PAYLOAD);
    });
    const { getXingchiapiUsage } = await import("engine/services/usage/xingchiapi.js");
    const usage = await getXingchiapiUsage({ accessToken: "jwt" }, null);

    expect(usage.raw?.canCheckin).toBe(false);
    expect(usage.raw?.checkedInToday).toBe(true);
    expect(usage.raw?.lastCheckinOk).toBe(true);
  });

  it("recognizes can_checkin=true even when local providerSpecificData had stale marker", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/v1/auth/me")) return jsonResponse(ME_PAYLOAD);
      return jsonResponse({ code: 0, data: { can_checkin: true } });
    });
    const { getXingchiapiUsage } = await import("engine/services/usage/xingchiapi.js");
    const usage = await getXingchiapiUsage(
      { accessToken: "jwt", lastCheckinDate: "2026-11-28", lastCheckinOk: true },
      null,
    );

    expect(usage.raw?.canCheckin).toBe(true);
    expect(usage.raw?.checkedInToday).toBe(false);
    expect(usage.raw?.lastCheckinDate).toBeNull();
  });

  it("keeps balance display working when GET /api/v1/user/checkin fails and keeps check-in disabled", async () => {
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes("/api/v1/auth/me")) return jsonResponse(ME_PAYLOAD);
      return jsonResponse({ message: "service busy" }, 503);
    });
    const { getXingchiapiUsage } = await import("engine/services/usage/xingchiapi.js");
    const usage = await getXingchiapiUsage({ accessToken: "jwt" }, null);

    expect(usage.quotas?.["Available Balance"]?.total).toBe(12.5);
    expect(usage.raw?.canCheckin).toBe(false);
    expect(usage.raw?.checkinStatusError).toBe("service busy");
  });
});

describe("getXingchiapiCheckinStatus", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.resetModules(); });

  it("recognizes date-based check-in timestamps from today vs past days", async () => {
    const now = new Date();
    const pad = (n: number) => String(n).padStart(2, "0");
    const today = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;

    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 0, data: { last_checkin_date: today } }));
    const { getXingchiapiCheckinStatus } = await import("engine/services/usage/xingchiapi.js");
    const doneToday = await getXingchiapiCheckinStatus({ accessToken: "jwt" }, null);
    expect(doneToday.canCheckin).toBe(false);
    expect(doneToday.checkedInToday).toBe(true);

    fetchMock.mockResolvedValueOnce(jsonResponse({ code: 0, data: { last_checkin_date: "2020-01-01" } }));
    const eligible = await getXingchiapiCheckinStatus({ accessToken: "jwt" }, null);
    expect(eligible.canCheckin).toBe(true);
    expect(eligible.checkedInToday).toBe(false);
  });
});

describe("checkinXingchiapi", () => {
  beforeEach(() => { vi.clearAllMocks(); vi.resetModules(); });

  it("queries GET /api/v1/user/checkin before posting and grants when eligible", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(CHECKIN_CAN_CLAIM_PAYLOAD))
      .mockResolvedValueOnce(jsonResponse({ code: 0, message: "success" }));

    const { checkinXingchiapi } = await import("engine/services/usage/xingchiapi.js");
    const result = await checkinXingchiapi({ accessToken: "jwt" }, null);

    expect(result.ok).toBe(true);
    expect(result.authError).toBeFalsy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
    expect(fetchMock.mock.calls[1][1].method).toBe("POST");
    expect(fetchMock.mock.calls[1][1].body).toBeUndefined();
  });

  it("skips POST when GET /api/v1/user/checkin reports already checked in today", async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse(CHECKIN_ALREADY_DONE_PAYLOAD));

    const { checkinXingchiapi } = await import("engine/services/usage/xingchiapi.js");
    const result = await checkinXingchiapi({ accessToken: "jwt" }, null);

    expect(result.ok).toBe(true);
    expect(result.alreadyCheckedIn).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].method).toBe("GET");
  });

  it("counts an HTTP 409 already-checked-in answer from POST as done, not as a failure", async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse(CHECKIN_CAN_CLAIM_PAYLOAD))
      .mockResolvedValueOnce(jsonResponse({ code: 409, message: "already checked in today" }, 409));

    const { checkinXingchiapi } = await import("engine/services/usage/xingchiapi.js");
    const result = await checkinXingchiapi({ accessToken: "jwt" }, null);

    expect(result.ok).toBe(true);
    expect(result.alreadyCheckedIn).toBe(true);
  });

  it("marks an expired token so the scheduler stops retrying today", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ code: "UNAUTHORIZED" }, 401));
    const { checkinXingchiapi } = await import("engine/services/usage/xingchiapi.js");
    const result = await checkinXingchiapi({ accessToken: "jwt" }, null);
    expect(result.ok).toBe(false);
    expect(result.authError).toBe(true);
  });

  it("extracts profile metadata alongside USD balances from /api/v1/auth/me", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        code: 0,
        data: {
          id: 901,
          email: "alice@example.com",
          username: "Alice",
          balance: 42.5,
          frozen_balance: 3,
          dedicated_balance: 7.25,
        },
      }),
    );

    const { fetchXingchiapiProfile, getXingchiapiUsage } = await import(
      "engine/services/usage/xingchiapi.js"
    );
    const profile = await fetchXingchiapiProfile("jwt-valid", null);
    const usage = await getXingchiapiUsage({ accessToken: "jwt-valid" }, null);

    expect(profile).toMatchObject({
      ok: true,
      userId: "901",
      email: "alice@example.com",
      username: "Alice",
      balance: 42.5,
      frozenBalance: 3,
      dedicatedBalance: 7.25,
    });
    expect(usage.raw?.email).toBe("alice@example.com");
    expect(usage.raw?.username).toBe("Alice");
  });

  it("refreshes an expired XingchiAPI JWT using refresh_token during profile probe, usage, and check-in", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const expiredJwt = makeJwt({ exp: nowSec - 600, user_id: 90138 });
    const freshJwt = makeJwt({ exp: nowSec + 86400, user_id: 90138 });

    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url === "https://xingchiapi.com/api/v1/auth/refresh") {
        const body = JSON.parse(String(init.body || "{}"));
        expect(body).toEqual({ refresh_token: "rt-old" });
        return jsonResponse({
          code: 0,
          data: { access_token: freshJwt, refresh_token: "rt-rotated", expires_in: 86400 },
        });
      }
      if (url === "https://xingchiapi.com/api/v1/auth/me") {
        expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${freshJwt}`);
        return jsonResponse({
          code: 0,
          data: { id: 90138, email: "kevin@gmail.com", username: "Kevin", balance: 4800 },
        });
      }
      if (url === "https://xingchiapi.com/api/v1/user/checkin" && init.method === "GET") {
        expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${freshJwt}`);
        return jsonResponse(CHECKIN_CAN_CLAIM_PAYLOAD);
      }
      if (url === "https://xingchiapi.com/api/v1/user/checkin" && init.method === "POST") {
        return jsonResponse({ code: 0, message: "success" });
      }
      return jsonResponse({}, 404);
    });

    const { fetchXingchiapiProfile, getXingchiapiUsage, checkinXingchiapi } = await import(
      "engine/services/usage/xingchiapi.js"
    );

    const profile = await fetchXingchiapiProfile(
      { accessToken: expiredJwt, refreshToken: "rt-old", userId: "90138" },
      null,
    );
    expect(profile.ok).toBe(true);
    expect(profile.email).toBe("kevin@gmail.com");
    expect(profile.updatedCredentials).toEqual({
      accessToken: freshJwt,
      refreshToken: "rt-rotated",
    });

    fetchMock.mockClear();
    const usage = await getXingchiapiUsage(
      { accessToken: expiredJwt, refreshToken: "rt-old", xingchiUserId: "90138" },
      null,
    );
    expect(usage.quotas?.["Available Balance"]?.total).toBe(4800);
    expect(usage.updatedCredentials).toEqual({
      accessToken: freshJwt,
      refreshToken: "rt-rotated",
    });
    const refreshCalls = fetchMock.mock.calls.filter(([u]) => String(u).includes("/auth/refresh"));
    expect(refreshCalls).toHaveLength(1);

    fetchMock.mockClear();
    const checkin = await checkinXingchiapi(
      { accessToken: expiredJwt, refreshToken: "rt-old", xingchiUserId: "90138" },
      null,
    );
    expect(checkin.ok).toBe(true);
    expect(checkin.updatedCredentials).toEqual({
      accessToken: freshJwt,
      refreshToken: "rt-rotated",
    });
  });

  it("falls back to browser storage scan when stored refresh_token was rotated externally", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const oldJwt = makeJwt({ exp: nowSec - 600, user_id: 90142 });
    const browserJwt = makeJwt({ exp: nowSec + 86400, user_id: 90142 });

    fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
      if (url === "https://xingchiapi.com/api/v1/auth/refresh") {
        return jsonResponse({ code: 401, message: "refresh token expired" }, 401);
      }
      if (url === "https://xingchiapi.com/api/v1/auth/me") {
        expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${browserJwt}`);
        return jsonResponse({ code: 0, data: { id: 90142, email: "568123016@qq.com", balance: 100 } });
      }
      if (url === "https://xingchiapi.com/api/v1/user/checkin") {
        return jsonResponse(CHECKIN_ALREADY_DONE_PAYLOAD);
      }
      return jsonResponse({}, 404);
    });

    const { getXingchiapiUsage } = await import("engine/services/usage/xingchiapi.js");
    const usage = await getXingchiapiUsage(
      { accessToken: oldJwt, refreshToken: "rt-stale", xingchiUserId: "90142" },
      null,
      {
        fallbackScanSession: () => ({
          accessToken: browserJwt,
          refreshToken: "rt-from-browser",
          userId: "90142",
        }),
      },
    );

    expect(usage.quotas?.["Available Balance"]?.total).toBe(100);
    expect(usage.updatedCredentials).toEqual({
      accessToken: browserJwt,
      refreshToken: "rt-from-browser",
    });
  });
});
