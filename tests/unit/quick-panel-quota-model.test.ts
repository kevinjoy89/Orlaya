import { describe, expect, it } from "vitest";
import {
  buildQuotaItems,
  classifyQuotaPercent,
  filterQuotaItems,
  formatQuotaCountdown,
  getQuotaPercent,
  getQuotaResetKind,
  maskAccountLabel,
  sortQuotaItems,
} from "@/panel/pages/quick-panel/quota/model";
import { getQuotaAccountStatus, getQuotaAvailabilityRank, parseQuotaData } from "@/panel/pages/dashboard/usage/components/ProviderLimits/utils";
import type { QuotaConnection, QuotaData } from "@/panel/pages/dashboard/usage/components/ProviderLimits/types";

const NOW = Date.parse("2026-12-17T00:00:00.000Z");

function connection(overrides: Partial<QuotaConnection> = {}): QuotaConnection {
  return {
    id: "conn-1",
    provider: "claude",
    authType: "oauth",
    name: "Work Account",
    email: "work@example.org",
    isActive: true,
    ...overrides,
  };
}

function quota(quotas: any[], noteType: string | null = null): QuotaData {
  return { quotas, noteType };
}

function buildOne(
  connectionOverrides: Partial<QuotaConnection>,
  quotaData: QuotaData | null,
  extra: { authRequired?: boolean } = {},
) {
  const [item] = buildQuotaItems([
    { connection: connection(connectionOverrides), quota: quotaData, ...extra },
  ]);
  return item;
}

describe("quota remaining percentage classification", () => {
  it("applies the 0 / 10 / 30 thresholds with inclusive attention bounds", () => {
    expect(classifyQuotaPercent(0)).toBe("depleted");
    expect(classifyQuotaPercent(0.01)).toBe("tight");
    expect(classifyQuotaPercent(9.99)).toBe("tight");
    expect(classifyQuotaPercent(10)).toBe("attention");
    expect(classifyQuotaPercent(30)).toBe("attention");
    expect(classifyQuotaPercent(30.01)).toBe("normal");
    expect(classifyQuotaPercent(100)).toBe("normal");
  });

  it("treats missing or uncomputable values as unknown instead of zero", () => {
    expect(classifyQuotaPercent(null)).toBe("unknown");
    expect(classifyQuotaPercent(undefined)).toBe("unknown");
    expect(classifyQuotaPercent(Number.NaN)).toBe("unknown");
    expect(classifyQuotaPercent(Number.POSITIVE_INFINITY)).toBe("unknown");
    expect(getQuotaPercent({ name: "missing" })).toBeNull();
    expect(getQuotaPercent({ name: "zero ceiling", used: 0, total: 0 })).toBeNull();
    expect(getQuotaPercent({ name: "balance", isCreditBalance: true, remaining: 12, total: 100 })).toBeNull();
  });

  it("derives the remaining percentage from the shared quota fields", () => {
    expect(getQuotaPercent({ name: "exact", remainingPercentage: 9.6 })).toBe(9.6);
    expect(getQuotaPercent({ name: "remaining", remaining: 42, total: 100 })).toBe(42);
    expect(getQuotaPercent({ name: "used", used: 60, total: 100 })).toBeCloseTo(40, 5);
    expect(getQuotaPercent({ name: "zero", remainingPercentage: 0 })).toBe(0);
    expect(getQuotaPercent({ name: "used up", used: 100, total: 100 })).toBe(0);
  });
});

describe("quota window reset kinds", () => {
  const future = "2026-12-18T00:00:00.000Z";

  it("distinguishes recurring resets, one-time expiry, permanent and unknown", () => {
    expect(getQuotaResetKind({ name: "session", resetAt: future })).toBe("recurring");
    expect(getQuotaResetKind({ name: "weekly", resetAt: future, recurring: true })).toBe("recurring");
    expect(getQuotaResetKind({ name: "bonus", resetAt: future, recurring: false })).toBe("one_time");
    expect(getQuotaResetKind({ name: "unlimited", unlimited: true })).toBe("permanent");
    expect(getQuotaResetKind({ name: "never", neverExpires: true, resetAt: null })).toBe("permanent");
    expect(getQuotaResetKind({ name: "missing" })).toBe("unknown");
    expect(getQuotaResetKind({ name: "bad time", resetAt: "not-a-date" })).toBe("unknown");
  });

  it("builds a window for each quota row with the matching kind and level", () => {
    const item = buildOne({}, quota([
      { name: "session (5h)", remainingPercentage: 18, resetAt: future },
      { name: "Bonus Pack", remainingPercentage: 4, resetAt: future, recurring: false },
      { name: "Lifetime", remainingPercentage: 60, neverExpires: true, resetAt: null },
      { name: "Unlimited", unlimited: true, resetAt: null },
      { name: "missing time", remainingPercentage: 20, resetAt: null },
      { name: "no data" },
    ]));
    expect(item.windows.map((w: any) => [w.name, w.kind, w.level, w.remainingPercent])).toEqual([
      ["session (5h)", "recurring", "attention", 18],
      ["Bonus Pack", "one_time", "tight", 4],
      ["Lifetime", "permanent", "normal", 60],
      ["Unlimited", "permanent", "normal", null],
      ["missing time", "unknown", "attention", 20],
      ["no data", "unknown", "unknown", null],
    ]);
  });

  it("uses resetAt only when it parses, keeping the original moment", () => {
    const item = buildOne({}, quota([{ name: "session", remainingPercentage: 50, resetAt: future }]));
    expect(item.windows[0].resetAt).toBe(new Date(future).toISOString());
    const missing = buildOne({}, quota([{ name: "session", remainingPercentage: 50, resetAt: "bad" }]));
    expect(missing.windows[0].kind).toBe("unknown");
    expect(missing.windows[0].resetAt).toBeNull();
  });

  it("treats an account-level unlimited note as a permanent normal window", () => {
    const item = buildOne({}, quota([], "unlimited"));
    expect(item.level).toBe("normal");
    expect(item.windows).toHaveLength(1);
    expect(item.windows[0].kind).toBe("permanent");
    expect(item.windows[0].level).toBe("normal");
  });
});

describe("quota account aggregation", () => {
  it("uses the tightest valid window and ignores unknown windows", () => {
    const tightest = buildOne({}, quota([
      { name: "weekly", remainingPercentage: 45, resetAt: "2026-12-18T00:00:00.000Z" },
      { name: "session", remainingPercentage: 5, resetAt: "2026-12-17T01:00:00.000Z" },
    ]));
    expect(tightest.level).toBe("tight");
    expect(tightest.worstPercent).toBe(5);

    const withUnknown = buildOne({}, quota([
      { name: "unknown" },
      { name: "weekly", remainingPercentage: 40 },
    ]));
    expect(withUnknown.level).toBe("normal");
    expect(withUnknown.worstPercent).toBe(40);

    const unknownOnly = buildOne({}, quota([{ name: "unknown" }, { name: "no time" }]));
    expect(unknownOnly.level).toBe("unknown");
    expect(unknownOnly.worstPercent).toBeNull();
  });

  it("marks exhausted, expired authorization and missing quota data correctly", () => {
    expect(buildOne({}, quota([{ name: "session", remainingPercentage: 0 }])).level).toBe("depleted");
    const auth = buildOne({}, quota([], "auth"));
    expect(auth.authRequired).toBe(true);
    expect(auth.level).toBe("auth");
    expect(auth.windows).toEqual([]);
    expect(buildOne({}, quota([], "credentials")).authRequired).toBe(true);
    expect(buildOne({}, quota([{ name: "session", remainingPercentage: 0 }]), { authRequired: true }).level).toBe("auth");
    expect(buildOne({}, null).level).toBe("unknown");
    expect(buildOne({}, null).worstPercent).toBeNull();
  });

  it("classifies provider accounts and local tools independently from usage data", () => {
    const provider = connection({ id: "provider-1", provider: "claude" });
    const local = connection({
      id: "local-agent-codex",
      provider: "local-agent-codex",
      authType: "local_agent",
      localAgentId: "codex",
      name: undefined,
      email: undefined,
      displayName: undefined,
    });
    const items = buildQuotaItems([
      { connection: provider, quota: quota([{ name: "session", remainingPercentage: 50 }]) },
      { connection: local, quota: quota([{ name: "session", remainingPercentage: 50 }]) },
    ]);
    const byId = Object.fromEntries(items.map((item: any) => [item.id, item]));
    expect(byId["provider-1"].source).toBe("provider");
    expect(byId["provider-1"].providerLabel).toBe("Claude Code");
    expect(byId["local-agent-codex"].source).toBe("local");
    expect(byId["local-agent-codex"].providerLabel).toBe("Codex");
    expect(filterQuotaItems(sortQuotaItems(items), "all")).toHaveLength(2);
    expect(filterQuotaItems(sortQuotaItems(items), "provider").map((i: any) => i.id)).toEqual(["provider-1"]);
    expect(filterQuotaItems(sortQuotaItems(items), "local").map((i: any) => i.id)).toEqual(["local-agent-codex"]);
  });
});

describe("quota account ordering", () => {
  it("orders depleted, tight, needs auth, attention, normal and unknown last", () => {
    const items = buildQuotaItems([
      { connection: connection({ id: "unknown" }), quota: quota([{ name: "x" }]) },
      { connection: connection({ id: "normal" }), quota: quota([{ name: "x", remainingPercentage: 50 }]) },
      { connection: connection({ id: "attention" }), quota: quota([{ name: "x", remainingPercentage: 20 }]) },
      { connection: connection({ id: "auth" }), quota: quota([], "auth") },
      { connection: connection({ id: "tight" }), quota: quota([{ name: "x", remainingPercentage: 5 }]) },
      { connection: connection({ id: "depleted" }), quota: quota([{ name: "x", remainingPercentage: 0 }]) },
    ]);
    expect(sortQuotaItems(items).map((item: any) => item.id)).toEqual([
      "depleted",
      "tight",
      "auth",
      "attention",
      "normal",
      "unknown",
    ]);
  });

  it("sorts items within the same level by their tightest remaining percentage", () => {
    const items = buildQuotaItems([
      { connection: connection({ id: "a" }), quota: quota([{ name: "x", remainingPercentage: 25 }]) },
      { connection: connection({ id: "b" }), quota: quota([{ name: "x", remainingPercentage: 11 }]) },
      { connection: connection({ id: "c" }), quota: quota([{ name: "x", remainingPercentage: 30 }]) },
    ]);
    expect(sortQuotaItems(items).map((item: any) => item.id)).toEqual(["b", "a", "c"]);
  });
});

describe("account masking", () => {
  it("masks emails and names without exposing the original account label", () => {
    expect(maskAccountLabel("work@example.org")).toBe("w***@example.org");
    expect(maskAccountLabel("Jane Doe")).toBe("J***");
    expect(maskAccountLabel("a@b.co")).toBe("a***@b.co");
    expect(maskAccountLabel("")).toBeNull();
    expect(maskAccountLabel(null)).toBeNull();
    expect(maskAccountLabel("work@example.org")).not.toContain("work@");
    const item = buildOne({ email: "work@example.org", name: undefined }, quota([{ name: "x", remainingPercentage: 50 }]));
    expect(item.accountLabel).toBe("work@example.org");
  });
});

describe("quota countdown formatting", () => {
  it("formats the remaining time until a reset or expiry", () => {
    expect(formatQuotaCountdown("2026-12-17T01:32:00.000Z", NOW)).toBe("1h 32m");
    expect(formatQuotaCountdown("2026-12-17T00:15:00.000Z", NOW)).toBe("15m");
    expect(formatQuotaCountdown("2026-12-19T05:30:00.000Z", NOW)).toBe("2d 5h 30m");
    expect(formatQuotaCountdown("2026-12-16T23:00:00.000Z", NOW)).toBeNull();
    expect(formatQuotaCountdown("nonsense", NOW)).toBeNull();
    expect(formatQuotaCountdown(null, NOW)).toBeNull();
  });
});

describe("credit balance semantics", () => {
  it("keeps incomplete balances unknown across both panels and availability sorting", () => {
    const data = quota(parseQuotaData("xingchiapi", { quotas: {
      "Available Balance": { isCreditBalance: true, remaining: 0, total: 0, remainingPercentage: 0 },
      "Dedicated Balance": { isCreditBalance: true },
      "Frozen Balance": { isCreditBalance: true, remaining: 5, total: 5, remainingPercentage: 100 },
    } }));
    expect(buildOne({}, data).level).toBe("unknown");
    expect(getQuotaAccountStatus(connection(), data, null).tone).toBe("muted");
    expect(getQuotaAvailabilityRank(connection(), { "conn-1": data })).toBe(2);
  });

  it("excludes FunTokenAPI transaction totals and frozen balances from the minimum", () => {
    const data = quota(parseQuotaData("funtoken-api", { quotas: {
      "Available Balance": { used: 0, total: 1, remaining: 1, remainingPercentage: 100, isCreditBalance: true, currency: "CNY" },
      "Frozen Balance": { used: 0, total: 0, remaining: 0, remainingPercentage: 0, isCreditBalance: true, currency: "CNY" },
      "Total Recharged": { used: 0, total: 5, remaining: 5, remainingPercentage: 100, isCreditBalance: true, currency: "CNY" },
      "Total Consumed": { used: 0, total: 0, remaining: 0, remainingPercentage: 0, isCreditBalance: true, currency: "CNY" },
    } }));
    const item = buildOne({ provider: "funtoken-api" }, data);
    expect(item.worstPercent).toBe(100);
    expect(item.windows.map((window) => window.name)).toEqual(["Available Balance"]);
  });

  it("ignores frozen balances and depletes only when every spendable balance is zero", () => {
    const positive = buildOne({}, quota([
      { name: "Available Balance", isCreditBalance: true, remaining: 0, total: 0 },
      { name: "Dedicated Balance", isCreditBalance: true, remaining: 12, total: 12 },
      { name: "Frozen Balance", isCreditBalance: true, remaining: 99, total: 99 },
    ]));
    expect(positive.level).toBe("normal");
    expect(positive.windows.map((window: any) => window.name)).toEqual(["Available Balance", "Dedicated Balance"]);

    const depleted = buildOne({}, quota([
      { name: "Available Balance", isCreditBalance: true, remaining: 0, total: 0 },
      { name: "Dedicated Balance", isCreditBalance: true, remaining: 0, total: 0 },
      { name: "Frozen Balance", isCreditBalance: true, remaining: 99, total: 99 },
    ]));
    expect(depleted.level).toBe("depleted");
    expect(depleted.worstPercent).toBeNull();
  });

  it("keeps explicit balance percentages for parity with dashboard bars", () => {
    const item = buildOne({}, quota([
      { name: "Available Balance", isCreditBalance: true, remainingPercentage: 100 },
      { name: "Dedicated Balance", isCreditBalance: true, remainingPercentage: 0 },
      { name: "Frozen Balance", isCreditBalance: true, remainingPercentage: 100 },
    ]));
    expect(item.windows.map((window: any) => window.remainingPercent)).toEqual([100, 0]);
    expect(item.level).toBe("normal");
  });
});
