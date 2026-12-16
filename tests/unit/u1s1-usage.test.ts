import { describe, it, expect, vi, beforeEach } from "vitest";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("engine/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchMock }));

import {
  normalizeU1s1Session,
  parseU1s1Me,
  getU1s1Usage,
  fetchU1s1Profile,
} from "engine/services/usage/u1s1.js";

// Recorded /api/me shape, with account identifiers replaced by placeholders
const ME_PAYLOAD = {
  email: "user@example.com",
  quota: {
    tokens_per_usd: 4444444,
    signup_credit_usd: 0,
    daily_free_usd: 0,
    daily_free_used_usd: 0,
    daily_free_remaining_usd: 0,
    daily_free_resets_at: "2026-11-30T16:00:00.000Z",
    daily_free_model: "deepseek-flash",
    mtd_usd: 0,
    total_usd: 4.744686,
    balance_spent_usd: 0,
    bonus_balance_usd: 0,
    gift_balance_usd: 0,
    paid_balance_usd: 0,
    remaining_usd: 0,
  },
  packages: [
    {
      id: 20747,
      kind: "login_checkin",
      total_tokens: 2000000,
      used_tokens: 0,
      remaining: 2000000,
      expires_at: "2026-12-30 13:10:36",
      note: "登录打卡赠送·每日一次",
    },
    {
      id: 1265,
      kind: "invite",
      total_tokens: 10000000,
      used_tokens: 10000000,
      remaining: 0,
      expires_at: null,
      note: "邀请奖励(被邀请方)",
    },
    {
      id: 1285,
      kind: "invite",
      total_tokens: 10000000,
      used_tokens: 10297441,
      remaining: 0,
      expires_at: null,
      note: "邀请奖励(邀请方)",
    },
  ],
  login_checkin: {
    today: "2026-11-30",
    claimed_today: true,
    claimed_at: "2026-11-30 13:10:36",
    tokens: 2000000,
    streak: 2,
    next_milestone_day: 7,
    next_milestone_tokens: 3000000,
    next_milestone_in_days: 5,
    phone_required: false,
  },
};

beforeEach(() => {
  fetchMock.mockReset();
});

describe("u1s1 session handling", () => {
  it("accepts a bare JWT", () => {
    expect(normalizeU1s1Session("eyJhbGciOi.test.sig")).toBe("eyJhbGciOi.test.sig");
  });

  it("strips the cookie name from a pasted Cookie header", () => {
    expect(normalizeU1s1Session("u1s1_session=eyJabc.def.ghi; u1s1_src=x")).toBe("eyJabc.def.ghi");
  });

  it("returns empty for non-string or blank input", () => {
    expect(normalizeU1s1Session(undefined)).toBe("");
    expect(normalizeU1s1Session("   ")).toBe("");
  });

  it("reports missing credentials instead of calling the site", async () => {
    const usage = await getU1s1Usage({}, null, "cn");
    expect(usage.noteType).toBe("credentials");
    expect(usage.message).toContain("u1s1 CN");
  });

  it("maps 401/403 responses to noteType=auth on both usage and profile probes", async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
    );

    const usage = await getU1s1Usage({ accessToken: "expired.jwt.tok" }, null, "cn");
    expect(usage.noteType).toBe("auth");

    const profile = await fetchU1s1Profile("expired.jwt.tok", null, "global");
    expect(profile.ok).toBe(false);
    expect(profile.authError).toBe(true);
    expect(profile.noteType).toBe("auth");
  });

  it("extracts user identity and balance when /api/me succeeds", async () => {
    const jwt = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: "uid-77" })).toString("base64url")}.sig`;

    fetchMock.mockResolvedValue(
      new Response(
        JSON.stringify({
          ...ME_PAYLOAD,
          quota: { ...ME_PAYLOAD.quota, remaining_usd: 3.25 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );

    const profile = await fetchU1s1Profile(jwt, null, "cn");
    expect(profile).toEqual({
      ok: true,
      userId: "uid-77",
      email: "user@example.com",
      username: null,
      balance: 3.25,
    });
  });
});

describe("u1s1 quota parsing", () => {
  const usage = parseU1s1Me(ME_PAYLOAD, "cn");
  const quotas = usage.quotas || {};

  it("labels the plan by site", () => {
    expect(usage.plan).toBe("u1s1 CN");
    expect(parseU1s1Me(ME_PAYLOAD, "global").plan).toBe("u1s1");
  });

  it("maps the wallet balance in USD under Available Balance", () => {
    expect(quotas["Available Balance"].remaining).toBe(0);
    expect(quotas["Available Balance"].currency).toBe("USD");
    expect(quotas["Available Balance"].isCreditBalance).toBe(true);
  });

  it("omits the daily allowance when the account has none", () => {
    expect(quotas["Daily Free"]).toBeUndefined();
  });

  it("groups usage packs by category and sums tokens with earliest expiry", () => {
    const pack = quotas["登录打卡赠送"];
    expect(pack.remaining).toBe(2000000);
    expect(pack.total).toBe(2000000);
    expect(pack.resetAt).toBe("2026-12-30T13:10:36+08:00");
    expect(quotas["邀请赠送 × 2"]).toEqual(
      expect.objectContaining({
        total: 20000000,
        used: 20297441,
        remaining: 0,
        remainingPercentage: 0,
      }),
    );
  });

  it("merges daily check-ins, streak bonuses, and keeps custom packs distinct", () => {
    const grouped = parseU1s1Me(
      {
        packages: [
          {
            id: 20740,
            kind: "login_checkin",
            note: "登录打卡赠送·每日一次",
            total_tokens: 2000000,
            used_tokens: 0,
            remaining: 2000000,
            expires_at: "2026-12-30 13:23:00",
          },
          {
            id: 20776,
            kind: "login_checkin",
            note: "登录打卡赠送·每日一次",
            total_tokens: 2000000,
            used_tokens: 0,
            remaining: 2000000,
            expires_at: "2026-12-31 09:09:00",
          },
          {
            id: 20779,
            kind: "login_checkin",
            note: "登录打卡赠送·每日一次",
            total_tokens: 2000000,
            used_tokens: 2000000,
            remaining: 0,
            expires_at: "2026-12-28 08:00:00",
          },
          {
            id: 20801,
            kind: "checkin_streak",
            note: "连续打卡第 3 天奖励·第 1 轮·仅限 u1s1 客户端使用",
            total_tokens: 1000000,
            used_tokens: 0,
            remaining: 1000000,
            expires_at: "2026-12-31 09:09:00",
          },
          {
            id: 30001,
            kind: "paid",
            note: "专享充值包",
            total_tokens: 5000000,
            used_tokens: 1000000,
            remaining: 4000000,
            expires_at: null,
          },
        ],
      },
      "cn",
    );

    const q = grouped.quotas || {};
    expect(q["登录打卡赠送 × 3"]).toEqual(
      expect.objectContaining({
        total: 6000000,
        used: 2000000,
        remaining: 4000000,
        // Exhausted earlier pack (12-28) does not shadow active pack earliest expiry (12-30)
        resetAt: "2026-12-30T13:23:00+08:00",
      }),
    );
    expect(q["连续打卡奖励"]).toEqual(
      expect.objectContaining({
        total: 1000000,
        used: 0,
        remaining: 1000000,
        resetAt: "2026-12-31T09:09:00+08:00",
      }),
    );
    expect(q["专享充值包"]).toEqual(
      expect.objectContaining({
        total: 5000000,
        used: 1000000,
        remaining: 4000000,
        resetAt: null,
      }),
    );
  });

  it("surfaces check-in state for the quota card", () => {
    expect(usage.raw?.lastCheckinDate).toBe("2026-11-30");
    expect(usage.raw?.lastCheckinOk).toBe(true);
    expect(usage.raw?.checkinStreak).toBe(2);
    expect(usage.raw?.nextMilestoneTokens).toBe(3000000);
    expect(usage.raw?.nextMilestoneInDays).toBe(5);
  });

  it("does not claim a check-in that has not happened", () => {
    const pending = parseU1s1Me(
      { login_checkin: { today: "2026-12-01", claimed_today: false } },
      "cn",
    );
    expect(pending.raw?.lastCheckinDate).toBeNull();
    expect(pending.raw?.lastCheckinOk).toBeNull();
  });
});
