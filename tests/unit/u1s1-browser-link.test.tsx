/**
 * Unified browser linking, multi-account import, privacy-safe label formatting,
 * and mixed balance + token-pack quota rendering tests for u1s1 and u1s1-cn
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const origDocument = globalThis.document;
const origFetch = globalThis.fetch;

const mocks = vi.hoisted(() => ({
  getProviderConnectionById: vi.fn(),
  getProviderConnections: vi.fn(),
  createProviderConnection: vi.fn(),
  updateProviderConnection: vi.fn(),
  findBrowserSessions: vi.fn(),
  fetchU1s1Profile: vi.fn(),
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
vi.mock("engine/services/usage/u1s1.js", async (importOriginal) => {
  const actual: any = await importOriginal();
  return {
    ...actual,
    fetchU1s1Profile: mocks.fetchU1s1Profile,
  };
});
vi.mock("engine/services/usage/xingchiapi.js", () => ({
  fetchXingchiapiProfile: vi.fn(),
  fetchXingchiapiActiveApiKey: vi.fn(),
}));
vi.mock("engine/services/usage/funtoken-api.js", () => ({
  fetchFuntokenProfile: vi.fn(),
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
}));
vi.mock("@/lib/oauth/providers", () => ({
  backfillCodexEmails: vi.fn(async () => {}),
}));

async function setTestLocale(locale: "en" | "zh-CN" | "zh-TW") {
  (globalThis as any).document = {
    cookie: `locale=${locale}`,
    documentElement: { lang: locale },
    body: null,
  };
  if (locale !== "en") {
    const dict = readFileSync(join(REPO, "public/i18n/literals", `${locale}.json`), "utf8");
    (globalThis as any).fetch = async () => ({
      ok: true,
      json: async () => JSON.parse(dict),
    });
  }
  const { reloadTranslations } = await import("@/i18n/runtime.js");
  await reloadTranslations();
}

describe("u1s1 unified /api/provider-link/browser integration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.updateProviderConnection.mockResolvedValue({});
  });

  afterEach(async () => {
    await setTestLocale("en");
    (globalThis as any).document = origDocument;
    (globalThis as any).fetch = origFetch;
  });

  it("links a single u1s1-cn browser session and derives username from email", async () => {
    const conn = {
      id: "u1-1",
      provider: "u1s1-cn",
      name: "My u1s1 Key",
      isActive: true,
      providerSpecificData: {},
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn);
    mocks.findBrowserSessions.mockReturnValue({
      scannedDirs: 1,
      tokens: [
        {
          token: "u1s1-session-jwt",
          expiry: 1_900_000_000,
          mtimeMs: 1000,
          isAuthKey: true,
          browser: "Chrome",
          profile: "Default",
          claims: {},
        },
      ],
    });
    mocks.fetchU1s1Profile.mockResolvedValue({
      ok: true,
      userId: "u-101",
      email: "kevinjoy@example.com",
      username: null,
      balance: 12.5,
    });

    const { POST } = await import("@/server/routes/api/provider-link/browser/route");
    const res = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "u1-1", provider: "u1s1-cn" }),
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "linked", connectionId: "u1-1" });
    expect(mocks.findBrowserSessions).toHaveBeenCalledWith("u1s1-cn");
    expect(mocks.fetchU1s1Profile).toHaveBeenCalledWith("u1s1-session-jwt", null, "cn");
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("u1-1", {
      email: "kevinjoy@example.com",
      providerSpecificData: {
        accessToken: "u1s1-session-jwt",
        u1s1UserId: "u-101",
        u1s1Username: "kevinjoy@example.com",
        sourceBrowser: "Chrome",
        sourceProfile: "Default",
        lastCheckinDate: null,
        lastCheckinMessage: null,
        lastCheckinOk: null,
      },
    });
  });

  it("skips expired sessions and imports multiple verified u1s1 accounts as switchable quota-only cards", async () => {
    const conn = {
      id: "u1-1",
      provider: "u1s1",
      name: "Key 1",
      isActive: true,
      providerSpecificData: {},
    };
    mocks.getProviderConnectionById.mockResolvedValue(conn);
    mocks.getProviderConnections.mockResolvedValue([conn]);
    mocks.findBrowserSessions.mockReturnValue({
      scannedDirs: 3,
      tokens: [
        { token: "stale-jwt", expiry: 1_900_000_000, mtimeMs: 3000, isAuthKey: true, browser: "Chrome", profile: "Default", claims: {} },
        { token: "alice-jwt", expiry: 1_900_000_000, mtimeMs: 2000, isAuthKey: true, browser: "Chrome", profile: "Profile 1", claims: {} },
        { token: "bob-jwt", expiry: 1_900_000_000, mtimeMs: 1000, isAuthKey: true, browser: "Safari", profile: "Default", claims: {} },
      ],
    });
    mocks.fetchU1s1Profile.mockImplementation(async (token: string) => {
      if (token === "alice-jwt") {
        return { ok: true, userId: "101", email: "kevinjoy89@126.com", username: "Alice", balance: 4.5 };
      }
      if (token === "bob-jwt") {
        return { ok: true, userId: "202", email: "kevinjoy89@gmail.com", username: null, balance: 0 };
      }
      return { ok: false, authError: true, noteType: "auth", balance: 0 };
    });
    mocks.createProviderConnection.mockResolvedValue({ id: "u1-2" });

    const { POST } = await import("@/server/routes/api/provider-link/browser/route");
    const discovery = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ connectionId: "u1-1", provider: "u1s1" }),
      }),
    );

    const body = await discovery.json();
    expect(body.status).toBe("multiple");
    expect(body.candidates).toEqual([
      { fingerprint: expect.any(String), username: "kevinjoy89@126.com", source: "Chrome · Profile 1", balance: 4.5, linked: false },
      { fingerprint: expect.any(String), username: "kevinjoy89@gmail.com", source: "Safari · Default", balance: 0, linked: false },
    ]);
    expect(JSON.stringify(body)).not.toContain("alice-jwt");

    const imported = await POST(
      new Request("http://localhost/api/provider-link/browser", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          connectionId: "u1-1",
          provider: "u1s1",
          action: "import_accounts",
          fingerprints: body.candidates.map((c: any) => c.fingerprint),
        }),
      }),
    );

    expect(imported.status).toBe(200);
    expect(await imported.json()).toEqual({
      status: "imported",
      connectionIds: ["u1-1", "u1-2"],
      primaryConnectionId: "u1-1",
    });
    expect(mocks.createProviderConnection).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "u1s1",
        apiKey: "",
        name: "kevinjoy89@gmail.com",
        email: "kevinjoy89@gmail.com",
        providerSpecificData: expect.objectContaining({
          accessToken: "bob-jwt",
          u1s1UserId: "202",
          u1s1Username: "kevinjoy89@gmail.com",
          sourceBrowser: "Safari",
          sourceProfile: "Default",
          quotaOnly: true,
        }),
      }),
    );
  });

  it("exposes u1s1Username through /api/providers/client without leaking accessToken", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      {
        id: "u1-1",
        provider: "u1s1-cn",
        authType: "apikey",
        name: "Key 1",
        isActive: true,
        priority: 1,
        providerSpecificData: {
          accessToken: "secret-cookie",
          u1s1UserId: "101",
          u1s1Username: "alice",
          sourceBrowser: "Edge",
          sourceProfile: "Profile 1",
          quotaOnly: true,
        },
      },
    ]);

    const { GET } = await import("@/server/routes/api/providers/client/route");
    const res = await GET(new Request("http://localhost/api/providers/client?accountStatus=all&sort=priority&all=1"));
    expect(res.status).toBe(200);
    const body = await res.json();

    expect(body.providerOptions).toContain("u1s1-cn");
    expect(body.connections[0].providerSpecificData).toEqual({
      u1s1UserId: "101",
      u1s1Username: "alice",
      sourceBrowser: "Edge",
      sourceProfile: "Profile 1",
      quotaOnly: true,
    });
    expect(JSON.stringify(body)).not.toContain("secret-cookie");
  });

  it("uses full emails for u1s1 labels, renders mixed quota packs, and marks quota-only rows in connection list", async () => {
    await setTestLocale("zh-CN");
    const { getConnectionLabel, parseQuotaData } = await import(
      "@/panel/pages/dashboard/usage/components/ProviderLimits/utils.ts"
    );
    const { default: QuotaDialPanel } = await import(
      "@/panel/pages/dashboard/usage/components/ProviderLimits/QuotaDialPanel.tsx"
    );
    const { default: ConnectionRow } = await import(
      "@/panel/pages/dashboard/providers/[id]/ConnectionRow.tsx"
    );

    expect(
      getConnectionLabel({
        id: "u1-1",
        provider: "u1s1-cn",
        name: "kevinjoy89",
        email: "kevinjoy89@126.com",
        providerSpecificData: { u1s1Username: "kevinjoy89" },
      }),
    ).toBe("kevinjoy89@126.com");
    expect(
      getConnectionLabel({
        id: "u1-2",
        provider: "u1s1-cn",
        name: "kevinjoy89 (535)",
        email: "kevinjoy89@gmail.com",
        providerSpecificData: { u1s1Username: "kevinjoy89" },
      }),
    ).toBe("kevinjoy89@gmail.com");

    const parsedQuotas = parseQuotaData("u1s1-cn", {
      quotas: {
        "Available Balance": {
          used: 0,
          total: 0,
          remaining: 0,
          remainingPercentage: 0,
          resetAt: null,
          isCreditBalance: true,
          currency: "USD",
        },
        "登录打卡赠送·每日一次": {
          used: 0,
          total: 2000000,
          remaining: 2000000,
          remainingPercentage: 100,
          resetAt: "2026-12-30T13:10:36+08:00",
        },
      },
    });

    const html = renderToStaticMarkup(
      <QuotaDialPanel layout="row" quotas={parsedQuotas} />,
    );

    expect(html).toContain("0.00");
    expect(html).toContain("USD");
    expect(html).toContain("可用余额");
    expect(html).toContain("登录打卡赠送·每日一次");
    expect(html).toContain("2M / 2M");
    expect(html).toContain("stroke-dasharray");

    const noop = () => {};
    const quotaOnlyRowHtml = renderToStaticMarkup(
      <ConnectionRow
        connection={{
          id: "u1-quota",
          provider: "u1s1-cn",
          authType: "apikey",
          name: "kevinjoy89",
          email: "kevinjoy89@126.com",
          isActive: true,
          testStatus: "error",
          lastError: "No API key configured (quota-only account)",
          providerSpecificData: { quotaOnly: true },
        }}
        proxyPools={[]}
        isOAuth={false}
        isFirst
        isLast={false}
        onMoveUp={noop}
        onMoveDown={noop}
        onToggleActive={noop}
        onEdit={noop}
        onDelete={noop}
        oneByOneStatus={{ state: "failed", error: "No API key configured (quota-only account)" }}
      />,
    );
    expect(quotaOnlyRowHtml).toContain("仅配额查询");
    expect(quotaOnlyRowHtml).not.toContain(">API Key<");
    expect(quotaOnlyRowHtml).not.toContain("失败：");
    expect(quotaOnlyRowHtml.match(/未配置 API 密钥（仅配额查询）/g)?.length).toBe(2); // title attr + visible pill text once

    const { default: Tooltip } = await import("@/shared/components/Tooltip.tsx");
    const tooltipHtml = renderToStaticMarkup(
      <Tooltip text="同步" className="w-full">
        <button type="button" className="w-full">同步授权</button>
      </Tooltip>,
    );
    expect(tooltipHtml).toContain("relative inline-flex w-full");

    const limitsSource = readFileSync(
      join(REPO, "src/panel/pages/dashboard/usage/components/ProviderLimits/index.tsx"),
      "utf8",
    );
    expect(limitsSource).toContain("stackCheckinAndSync = Boolean(checkinUi && isBrowserRow)");
    expect(limitsSource).toContain('className="flex flex-col items-stretch gap-1.5" data-testid="row-actions-vertical-stack"');

    const { getBrowserLinkRedirectNotice, isBoundBrowserCard } = await import(
      "@/panel/pages/dashboard/usage/components/ProviderLimits/utils.ts"
    );

    expect(
      isBoundBrowserCard({ id: "k1", provider: "xingchiapi", name: "Key 1", providerSpecificData: {} }),
    ).toBe(false);
    expect(
      isBoundBrowserCard({
        id: "wey",
        provider: "xingchiapi",
        name: "WEY",
        email: "wey@example.com",
        providerSpecificData: { xingchiUserId: "30921" },
      }),
    ).toBe(true);

    expect(
      getBrowserLinkRedirectNotice(
        "k1",
        "conn-kevin",
        { id: "k1", provider: "xingchiapi", name: "Key 1", providerSpecificData: {} },
        { id: "conn-kevin", provider: "xingchiapi", email: "kevinjoy89@126.com" },
      ),
    ).toBeNull();

    expect(
      getBrowserLinkRedirectNotice(
        "conn-wey",
        "conn-kevin",
        {
          id: "conn-wey",
          provider: "xingchiapi",
          name: "WEY",
          email: "wey@example.com",
          providerSpecificData: { xingchiUserId: "30921" },
        },
        { id: "conn-kevin", provider: "xingchiapi", email: "kevinjoy89@126.com" },
      ),
    ).toBe(
      "浏览器中未找到当前账号的活跃会话，已改为同步「kevinjoy89@126.com」（当前卡片未被覆盖）。请在浏览器登录原账号后重试。",
    );

    await setTestLocale("zh-TW");
    expect(
      getBrowserLinkRedirectNotice(
        "conn-wey",
        "conn-kevin",
        {
          id: "conn-wey",
          provider: "xingchiapi",
          name: "WEY",
          email: "wey@example.com",
          providerSpecificData: { xingchiUserId: "30921" },
        },
        { id: "conn-kevin", provider: "xingchiapi", email: "kevinjoy89@126.com" },
      ),
    ).toBe(
      "瀏覽器中未找到目前帳號的活躍工作階段，已改為同步「kevinjoy89@126.com」（目前卡片未被覆寫）。請在瀏覽器登入原帳號後重試。",
    );
  });

  it("loads shared pa-modal styles with Modal and renders EditConnectionModal form structure", async () => {
    const modalSource = readFileSync(
      join(REPO, "src/shared/components/Modal.tsx"),
      "utf8",
    );
    const modalCss = readFileSync(
      join(REPO, "src/shared/components/pa-modal.css"),
      "utf8",
    );
    expect(modalSource).toContain('import "./pa-modal.css"');
    expect(modalCss).toContain("[data-modal-root]:is(.provider-aurora *, .pa-modal) .pa-form-grid");
    expect(modalCss).toContain("[data-modal-root]:is(.provider-aurora *, .pa-modal) .pa-stepper");
    expect(modalCss).toContain("[data-modal-root]:is(.provider-aurora *, .pa-modal) .pa-btn");
    expect(modalCss).toContain(":root:not(.dark) [data-modal-root]:is(.provider-aurora *, .pa-modal) .pa-btn");

    const { default: EditConnectionModal } = await import(
      "@/shared/components/EditConnectionModal.tsx"
    );
    const modalHtml = renderToStaticMarkup(
      <EditConnectionModal
        isOpen
        connection={{
          id: "u1-edit",
          provider: "u1s1-cn",
          authType: "apikey",
          name: "kevinjoy89@126.com",
          email: "kevinjoy89@126.com",
          priority: 2,
          providerSpecificData: { u1s1UserId: "535", u1s1Username: "kevinjoy89" },
        }}
        proxyPools={[]}
        onSave={async () => {}}
        onClose={() => {}}
      />,
    );
    expect(modalHtml).toContain("data-modal-root");
    expect(modalHtml).toContain("pa-modal");
    expect(modalHtml).toContain("pa-form-grid");
    expect(modalHtml).toContain("pa-half flex flex-col");
    expect(modalHtml).toContain("pa-stepper");
    expect(modalHtml).toContain("pa-subpanel");
    expect(modalHtml).toContain("pa-modal-test");
  });
});
