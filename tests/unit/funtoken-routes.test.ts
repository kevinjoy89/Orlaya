/**
 * Route-level, persistence, and UI label/dial tests for FunTokenAPI
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const mocks = vi.hoisted(() => ({
  getProviderConnectionById: vi.fn(),
  getProviderConnections: vi.fn(),
  createProviderConnection: vi.fn(),
  updateProviderConnection: vi.fn(),
  findBrowserSessions: vi.fn(),
  fetchFuntokenProfile: vi.fn(),
  checkinFuntoken: vi.fn(),
  getUsageForProvider: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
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
  findDashboardToken: vi.fn(() => ({ scannedDirs: 0 })),
  findDashboardTokens: vi.fn(() => ({ tokens: [], scannedDirs: 0 })),
}));
vi.mock("engine/services/usage/funtoken-api.js", () => ({
  fetchFuntokenProfile: mocks.fetchFuntokenProfile,
  checkinFuntoken: mocks.checkinFuntoken,
}));
vi.mock("engine/services/usage/xingchiapi.js", () => ({
  fetchXingchiapiProfile: vi.fn(),
  fetchXingchiapiActiveApiKey: vi.fn(),
  checkinXingchiapi: vi.fn(),
}));
vi.mock("engine/services/usage.js", () => ({
  getUsageForProvider: mocks.getUsageForProvider,
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
}));
vi.mock("@/lib/oauth/providers", () => ({
  backfillCodexEmails: vi.fn(async () => {}),
}));

describe("FunTokenAPI browser linking & session persistence routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateProviderConnection.mockResolvedValue({});
  });

  it("links FunTokenAPI session storing refreshToken, deviceId, and derived nickname", async () => {
    const conn = {
      id: "fun-1",
      provider: "funtoken-api",
      name: "Key 1",
      isActive: true,
      providerSpecificData: {},
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn);
    mocks.findBrowserSessions.mockReturnValue({
      scannedDirs: 1,
      tokens: [
        {
          token: "at-initial",
          refreshToken: "rt-initial",
          deviceId: "dev-browser-1",
          expiry: 1_900_000_000,
          mtimeMs: 1000,
          isAuthKey: true,
          browser: "Edge",
          profile: "Default",
          claims: { userId: "34" },
        },
      ],
    });
    mocks.fetchFuntokenProfile.mockResolvedValue({
      ok: true,
      userId: "34",
      email: "kevinjoy89@126.com",
      username: "",
      balance: 48.38,
      frozenBalance: 0,
      totalConsumed: 0.72,
      updatedCredentials: {
        accessToken: "at-refreshed",
        refreshToken: "rt-rotated",
        funtokenDeviceId: "dev-browser-1",
      },
    });

    const { POST } = await import("@/server/routes/api/provider-link/browser/route");
    const res = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "fun-1", provider: "funtoken-api" }),
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "linked", connectionId: "fun-1" });
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("fun-1", {
      providerSpecificData: {
        accessToken: "at-refreshed",
        refreshToken: "rt-rotated",
        funtokenDeviceId: "dev-browser-1",
        funtokenUserId: "34",
        funtokenUsername: "kevinjoy89",
        lastCheckinDate: null,
        lastCheckinMessage: null,
        lastCheckinOk: null,
      },
    });
  });

  it("discovers multiple FunTokenAPI accounts and imports switchable quota-only cards", async () => {
    const conn = {
      id: "fun-1",
      provider: "funtoken-api",
      name: "Key 1",
      isActive: true,
      providerSpecificData: {},
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn);
    mocks.getProviderConnections.mockResolvedValue([conn]);
    mocks.findBrowserSessions.mockReturnValue({
      scannedDirs: 2,
      tokens: [
        { token: "at-1", refreshToken: "rt-1", deviceId: "d1", expiry: 1_900_000_000, mtimeMs: 2000, isAuthKey: true, browser: "Chrome", profile: "Default", claims: {} },
        { token: "at-2", refreshToken: "rt-2", deviceId: "d2", expiry: 1_900_000_000, mtimeMs: 1000, isAuthKey: true, browser: "Edge", profile: "Profile 1", claims: {} },
      ],
    });
    mocks.fetchFuntokenProfile.mockImplementation(async ({ accessToken }: any) => {
      if (accessToken === "at-1") {
        return { ok: true, userId: "34", email: "kevin@126.com", username: "kevinjoy89", balance: 48.38, frozenBalance: 0, totalConsumed: 0.72 };
      }
      return { ok: true, userId: "99", email: "second@example.com", username: null, balance: 12.5, frozenBalance: 0, totalConsumed: 0 };
    });
    mocks.createProviderConnection.mockResolvedValue({ id: "fun-2" });

    const { POST } = await import("@/server/routes/api/provider-link/browser/route");
    const discovery = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "fun-1", provider: "funtoken-api" }),
      }),
    );
    const body = await discovery.json();
    expect(body.status).toBe("multiple");
    expect(body.candidates).toEqual([
      { fingerprint: expect.any(String), username: "kevinjoy89", source: "Chrome · Default", balance: 48.38, linked: false },
      { fingerprint: expect.any(String), username: "second", source: "Edge · Profile 1", balance: 12.5, linked: false },
    ]);
    expect(JSON.stringify(body)).not.toContain("rt-1");
    expect(JSON.stringify(body)).not.toContain("kevin@126.com");

    const imported = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connectionId: "fun-1",
          provider: "funtoken-api",
          action: "import_accounts",
          fingerprints: body.candidates.map((c: any) => c.fingerprint),
        }),
      }),
    );
    expect(imported.status).toBe(200);
    expect(await imported.json()).toEqual({
      status: "imported",
      connectionIds: ["fun-1", "fun-2"],
      primaryConnectionId: "fun-1",
    });
    expect(mocks.createProviderConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "funtoken-api",
        apiKey: "",
        name: "second",
        providerSpecificData: expect.objectContaining({
          accessToken: "at-2",
          refreshToken: "rt-2",
          funtokenUserId: "99",
          funtokenUsername: "second",
          quotaOnly: true,
        }),
      }),
    );
  });

  it("persists refreshed FunTokenAPI credentials from GET /api/usage/[id] without leaking tokens in HTTP JSON", async () => {
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "fun-1",
      provider: "funtoken-api",
      authType: "apikey",
      providerSpecificData: { accessToken: "at-old", refreshToken: "rt-old", funtokenUserId: "34" },
    });
    mocks.getUsageForProvider.mockResolvedValue({
      plan: "FunTokenAPI",
      quotas: {
        "Available Balance": { used: 0, total: 48.38, remaining: 48.38, remainingPercentage: 100, resetAt: null, unlimited: false, isCreditBalance: true, currency: "CNY" },
      },
      raw: { canCheckin: true, checkedInToday: false },
      updatedCredentials: { accessToken: "at-new", refreshToken: "rt-new", funtokenDeviceId: "dev-1" },
    });

    const { GET } = await import("@/server/routes/api/usage/[connectionId]/route");
    const res = await GET(new Request("http://localhost/api/usage/fun-1"), {
      params: Promise.resolve({ connectionId: "fun-1" }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.updatedCredentials).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("at-new");
    expect(JSON.stringify(body)).not.toContain("rt-new");
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("fun-1", {
      providerSpecificData: expect.objectContaining({
        accessToken: "at-new",
        refreshToken: "rt-new",
        funtokenDeviceId: "dev-1",
      }),
    });
  });

  it("handles POST /api/usage/[id]/checkin for FunTokenAPI without marking closed accounts checked in", async () => {
    mocks.getProviderConnectionById.mockResolvedValue({
      id: "fun-1",
      provider: "funtoken-api",
      providerSpecificData: { accessToken: "at-1", refreshToken: "rt-1", funtokenUserId: "34" },
    });
    mocks.checkinFuntoken.mockResolvedValue({
      ok: false,
      checkinDisabled: true,
      message: "本月还没有充值，充值任意金额（不低于 5 元）后，本月内可随时签到。",
      updatedCredentials: { accessToken: "at-new", refreshToken: "rt-new", funtokenDeviceId: "dev-1" },
    });

    const { POST } = await import("@/server/routes/api/usage/[connectionId]/checkin/route");
    const res = await POST(new Request("http://localhost/api/usage/fun-1/checkin", { method: "POST" }), {
      params: Promise.resolve({ connectionId: "fun-1" }),
    });

    expect(res.status).toBe(409);
    const body = await res.json();
    expect(body.updatedCredentials).toBeUndefined();
    const [, patch] = mocks.updateProviderConnection.mock.calls[0];
    expect(patch.providerSpecificData.accessToken).toBe("at-new");
    expect(patch.providerSpecificData.lastCheckinDate).toBeUndefined();
  });

  it("includes funtoken-api connections in GET /api/providers/client for quota card rendering", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      {
        id: "fun-key-only",
        provider: "funtoken-api",
        authType: "apikey",
        name: "Key 1",
        isActive: true,
        priority: 1,
        providerSpecificData: {
          connectionProxyEnabled: false,
        },
      },
      {
        id: "fun-linked",
        provider: "funtoken-api",
        authType: "apikey",
        name: "kevinjoy89",
        isActive: true,
        priority: 2,
        providerSpecificData: {
          accessToken: "secret-at",
          refreshToken: "secret-rt",
          funtokenDeviceId: "secret-dev",
          funtokenUserId: "34",
          funtokenUsername: "kevinjoy89",
          quotaOnly: true,
        },
      },
    ]);

    const { GET } = await import("@/server/routes/api/providers/client/route");
    const res = await GET(new Request("http://localhost/api/providers/client?accountStatus=all&sort=priority&all=1"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.providerOptions).toContain("funtoken-api");
    expect(body.connections.map((c: any) => c.id)).toEqual(["fun-key-only", "fun-linked"]);
    expect(body.connections[1].providerSpecificData).toEqual({
      quotaOnly: true,
      funtokenUserId: "34",
      funtokenUsername: "kevinjoy89",
    });
    expect(JSON.stringify(body)).not.toContain("secret-at");
    expect(JSON.stringify(body)).not.toContain("secret-rt");
    expect(JSON.stringify(body)).not.toContain("secret-dev");
  });
});

describe("FunTokenAPI card UI helpers & CNY panel rendering", () => {
  const origDoc = globalThis.document;
  const origFetch = globalThis.fetch;

  afterEach(async () => {
    const { reloadTranslations } = await import("@/i18n/runtime.js");
    (globalThis as any).document = { cookie: "locale=en", documentElement: { lang: "en" }, body: null };
    await reloadTranslations();
    (globalThis as any).document = origDoc;
    (globalThis as any).fetch = origFetch;
  });

  it("renders CNY balance labels, hides key names, and displays closed_message tooltip", async () => {
    const { reloadTranslations } = await import("@/i18n/runtime.js");
    const dict = readFileSync(join(REPO, "public/i18n/literals/zh-CN.json"), "utf8");
    (globalThis as any).document = { cookie: "locale=zh-CN", documentElement: { lang: "zh-CN" }, body: null };
    (globalThis as any).fetch = async () => ({ ok: true, json: async () => JSON.parse(dict) });
    await reloadTranslations();

    const { default: QuotaDialPanel } = await import(
      "@/panel/pages/dashboard/usage/components/ProviderLimits/QuotaDialPanel.tsx"
    );
    const html = renderToStaticMarkup(
      React.createElement(QuotaDialPanel, {
        quotas: [
          { name: "Available Balance", used: 0, total: 48.3828, remaining: 48.3828, isCreditBalance: true, currency: "CNY" },
          { id: "frozen_balance", name: "Frozen Balance", used: 0, total: 0, remaining: 0, isCreditBalance: true, currency: "CNY" },
          { name: "Total Recharged", used: 0, total: 2.6, remaining: 2.6, isCreditBalance: true, currency: "CNY" },
          { name: "Total Consumed", used: 0, total: 0.7172, remaining: 0.7172, isCreditBalance: true, currency: "CNY" },
        ],
      }),
    );
    expect(html).toContain("48.3828");
    expect(html).toContain("2.60");
    expect(html).toContain("0.7172");
    expect(html).toContain("CNY");
    expect(html).toContain("grid-cols-3");
    expect(html).toContain("可用余额");
    expect(html).toContain("冻结余额");
    expect(html).toContain("累计充值");
    expect(html).toContain("累计消费");
    expect(html.indexOf("冻结余额")).toBeLessThan(html.indexOf("累计充值"));
    expect(html.indexOf("累计充值")).toBeLessThan(html.indexOf("累计消费"));

    const { default: ProviderIcon } = await import("@/shared/components/ProviderIcon.tsx");
    const { AI_PROVIDERS } = await import("@/shared/constants/providers.js");
    const funMeta = AI_PROVIDERS["funtoken-api"];
    const iconHtml = renderToStaticMarkup(
      React.createElement(ProviderIcon, {
        src: null,
        alt: "funtoken-api",
        size: 32,
        fallbackText: funMeta.textIcon,
        fallbackColor: funMeta.color,
        fallbackBg: `${funMeta.color}15`,
      }),
    );
    expect(iconHtml).toContain("FT");
    expect(iconHtml).toContain("#0969DA");

    const { getConnectionLabel, getXingchiapiCheckinUiState, getQuotaAccountStatus } = await import(
      "@/panel/pages/dashboard/usage/components/ProviderLimits/utils.ts"
    );

    expect(
      getConnectionLabel({
        id: "fun-1",
        provider: "funtoken-api",
        name: "Key 1",
        email: "kevinjoy89@126.com",
        providerSpecificData: { funtokenUsername: "Kevin" },
      }),
    ).toBe("Kevin");
    expect(
      getConnectionLabel({
        id: "fun-2",
        provider: "funtoken-api",
        name: "Key 1",
        email: "kevinjoy89@126.com",
        providerSpecificData: {},
      }),
    ).toBe("kevinjoy89");

    const disabledUi = getXingchiapiCheckinUiState(false, {
      quotas: [{ name: "Available Balance", total: 48, isCreditBalance: true, currency: "CNY" }],
      noteType: "none",
      raw: {
        canCheckin: false,
        checkedInToday: false,
        checkinDisabled: true,
        checkinDisabledReason: "本月还没有充值，充值任意金额（不低于 5 元）后，本月内可随时签到。",
      },
    });
    expect(disabledUi.canCheckin).toBe(false);
    expect(disabledUi.tooltip).toBe("本月还没有充值，充值任意金额（不低于 5 元）后，本月内可随时签到。");

    // Exhausted balance must be Critical even when Total Consumed > 0
    const depletedStatus = getQuotaAccountStatus(
      { id: "fun-1", provider: "funtoken-api", isActive: true },
      {
        quotas: [
          { name: "Available Balance", total: 0, remaining: 0, isCreditBalance: true, currency: "CNY" },
          { id: "frozen_balance", name: "Frozen Balance", total: 0, remaining: 0, isCreditBalance: true, currency: "CNY" },
          { id: "consumed", name: "Total Consumed", total: 10, remaining: 10, isCreditBalance: true, currency: "CNY" },
        ],
      },
      null,
    );
    expect(depletedStatus.tone).toBe("err");

    // API-key-only balances keep the account healthy while guiding the user to link or re-link for check-in
    const keyOnlyStatus = getQuotaAccountStatus(
      { id: "fun-key", provider: "funtoken-api", isActive: true },
      {
        noteType: "credentials",
        quotas: [{ name: "Available Balance", total: 99.9, remaining: 99.9, isCreditBalance: true, currency: "CNY" }],
      },
      null,
    );
    expect(keyOnlyStatus.tone).toBe("ok");

    const keyOnlyCheckin = getXingchiapiCheckinUiState(false, {
      noteType: "credentials",
      quotas: [{ name: "Available Balance", total: 99.9, remaining: 99.9, isCreditBalance: true, currency: "CNY" }],
      raw: {},
    });
    expect(keyOnlyCheckin.canCheckin).toBe(false);
    expect(keyOnlyCheckin.tooltip).toBe("请先关联账号令牌后再签到");
  });
});
