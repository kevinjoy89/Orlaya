import { describe, it, expect, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DEFAULT_QUOTA_VIEW_PAGE_SIZE,
  LOCAL_AGENT_PROVIDERS,
  getQuotaGroupKind,
  getQuotaSummaryConnections,
  getQuotaSource,
  groupConnectionsByProvider,
  searchQuotaGroups,
  flattenQuotaGroups,
  matchesQuotaStatusFilter,
  normalizeQuotaViewPageSize,
  paginateItems,
} from "@/panel/pages/dashboard/usage/components/ProviderLimits/quotaSources.ts";
import QuotaDialPanel from "@/panel/pages/dashboard/usage/components/ProviderLimits/QuotaDialPanel.tsx";
import MiniMaxAuthModal from "@/panel/pages/dashboard/usage/components/ProviderLimits/MiniMaxAuthModal.tsx";
import WorkBuddyAuthModal from "@/panel/pages/dashboard/usage/components/ProviderLimits/WorkBuddyAuthModal.tsx";
import CodexResetCreditsBar from "@/panel/pages/dashboard/usage/components/ProviderLimits/CodexResetCreditsBar.tsx";
import QuotaSidebar from "@/panel/pages/dashboard/usage/components/ProviderLimits/QuotaSidebar.tsx";
import QuotaSummaryBar from "@/panel/pages/dashboard/usage/components/ProviderLimits/QuotaSummaryBar.tsx";
import QuotaPaginationBar from "@/panel/pages/dashboard/usage/components/ProviderLimits/QuotaPaginationBar.tsx";
import {
  clearQuotaConnectionsSnapshot,
  getClientOfflineBadgeInfo,
  getKimiFreeTierTooltip,
  getQuotaAccountStatus,
  getQuotaConnectionsSnapshot,
  isQuotaEntryFresh,
  markQuotaConnectionFetched,
  mergeLocalAgentQuotaSnapshot,
  mergeAntigravityQuota,
  setQuotaConnectionsSnapshot,
  shouldFetchQuotaConnection,
  sortVisibleConnections,
} from "@/panel/pages/dashboard/usage/components/ProviderLimits/utils.ts";
import { reloadTranslations, translate } from "@/i18n/runtime.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const origDocument = globalThis.document;
const origFetch = globalThis.fetch;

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
  await reloadTranslations();
}

describe("配额查询方案 C：三类来源、每页5条分页与行布局单元测试", () => {
  it("clears stale Trae CN check-in state on authentication failure and accepts a fresh snapshot", () => {
    const conn = { id: "local-agent-trae_cn" };
    const previous = { quotas: [], raw: { checkin: { done: true }, checkinDate: "2026-12-19" } };
    const rejected = mergeLocalAgentQuotaSnapshot(previous, {
      quotas: [], message: "auth", noteType: "auth", raw: { checkin: { done: false } },
    }, "2026-12-19");
    expect(getQuotaAccountStatus(conn, rejected, null).tone).toBe("err");
    expect(rejected.raw?.checkin?.done).toBe(false);
    const restored = mergeLocalAgentQuotaSnapshot(rejected, {
      quotas: [{ name: "Credits", total: 100, used: 25 }], raw: { checkin: { done: false } },
    }, "2026-12-19");
    expect(restored.quotas).toHaveLength(1);
    expect(restored.noteType).toBeUndefined();
    expect(restored.raw?.checkin?.done).toBe(false);
  });

  afterEach(async () => {
    LOCAL_AGENT_PROVIDERS.clear();
    await setTestLocale("en");
    (globalThis as any).document = origDocument;
    (globalThis as any).fetch = origFetch;
  });

  it("按来源正确分类内置供应商、浏览器授权站点与未来本地 Agent", () => {
    expect(getQuotaSource("codex")).toBe("builtin");
    expect(getQuotaSource("deepseek")).toBe("builtin");
    expect(getQuotaSource("xingchiapi")).toBe("browser");
    expect(getQuotaSource("funtoken-api")).toBe("browser");

    LOCAL_AGENT_PROVIDERS.add("workbuddy-local");
    expect(getQuotaSource("workbuddy-local")).toBe("local_agent");
  });

  it("默认每页展示 5 条并支持合法每页条数归一化与切片", () => {
    expect(DEFAULT_QUOTA_VIEW_PAGE_SIZE).toBe(5);
    expect(normalizeQuotaViewPageSize(undefined)).toBe(5);
    expect(normalizeQuotaViewPageSize("999")).toBe(5);
    expect(normalizeQuotaViewPageSize("10")).toBe(10);
    expect(normalizeQuotaViewPageSize(20)).toBe(20);

    const items = Array.from({ length: 12 }, (_, idx) => `p-${idx + 1}`);
    const page1 = paginateItems(items, 1, DEFAULT_QUOTA_VIEW_PAGE_SIZE);
    expect(page1).toEqual({
      items: ["p-1", "p-2", "p-3", "p-4", "p-5"],
      page: 1,
      totalPages: 3,
      total: 12,
      start: 1,
      end: 5,
    });

    const overflow = paginateItems(items, 99, DEFAULT_QUOTA_VIEW_PAGE_SIZE);
    expect(overflow).toEqual({
      items: ["p-11", "p-12"],
      page: 3,
      totalPages: 3,
      total: 12,
      start: 11,
      end: 12,
    });

    const empty = paginateItems([], 1, DEFAULT_QUOTA_VIEW_PAGE_SIZE);
    expect(empty).toEqual({
      items: [],
      page: 1,
      totalPages: 1,
      total: 0,
      start: 0,
      end: 0,
    });
  });

  it("正确分组并识别余额型、窗口型与异常/按量分组", () => {
    const conns = [
      { id: "c1", provider: "xingchiapi", isActive: true },
      { id: "c2", provider: "glm-cn", isActive: true },
      { id: "c3", provider: "glm-cn", isActive: true },
      { id: "c4", provider: "opencodego", isActive: false },
    ];
    const groups = groupConnectionsByProvider(conns);
    expect(groups.map((g) => g.provider)).toEqual(["xingchiapi", "glm-cn", "opencodego"]);
    expect(groups[1].conns).toHaveLength(2);

    const quotaData = {
      c1: { quotas: [{ name: "Available Balance", remaining: 100, isCreditBalance: true, currency: "USD" }] },
      c2: { quotas: [{ name: "Session", used: 90, total: 100, remainingPercentage: 10 }] },
      c3: { quotas: [{ name: "Session", used: 10, total: 100, remainingPercentage: 90 }] },
      c4: { quotas: [], message: "Disabled" },
    };
    const errors = {};

    expect(getQuotaGroupKind(groups[0].conns, quotaData, errors)).toBe("balance");
    expect(getQuotaGroupKind(groups[1].conns, quotaData, errors)).toBe("window");
    expect(getQuotaGroupKind(groups[2].conns, quotaData, errors)).toBe("degraded");

    expect(matchesQuotaStatusFilter("balance", groups[0].conns, quotaData, errors)).toBe(true);
    expect(matchesQuotaStatusFilter("critical", groups[1].conns, quotaData, errors)).toBe(true);
    expect(matchesQuotaStatusFilter("critical", groups[0].conns, quotaData, errors)).toBe(false);
    expect(matchesQuotaStatusFilter("query-error", groups[2].conns, quotaData, errors)).toBe(false);
  });

  it("查询异常只保留查询失败的账号", () => {
    const groups = groupConnectionsByProvider([
      { id: "metered", provider: "codex" },
      { id: "failed", provider: "codex" },
      { id: "missing", provider: "codex" },
    ]);
    const quotas = { metered: { noteType: "metered" }, failed: { noteType: "auth" } };
    expect(getQuotaSummaryConnections(groups, "all", "query-error", quotas, {}).map(({ id }) => id))
      .toEqual(["failed"]);
  });

  it("搜索账号时只保留命中的账号，搜索供应商时保留整个账号组", () => {
    const groups = groupConnectionsByProvider([
      { id: "c1", provider: "codex", name: "Alpha", email: "alpha@example.com" },
      { id: "c2", provider: "codex", name: "Beta", email: "beta@example.com" },
      { id: "f1", provider: "funtoken-api", name: "Gamma", email: "gamma@example.com" },
    ]);
    const providerLabel = (provider: string) => provider === "codex" ? "OpenAI Codex" : provider;

    const accountResults = searchQuotaGroups(groups, "ALPHA@EXAMPLE.COM", providerLabel);
    expect(accountResults).toHaveLength(1);
    expect(accountResults[0].conns.map((conn) => conn.id)).toEqual(["c1"]);
    expect(flattenQuotaGroups(accountResults).map((conn) => conn.id)).toEqual(["c1"]);

    const providerResults = searchQuotaGroups(groups, "openai codex", providerLabel);
    expect(providerResults).toHaveLength(1);
    expect(providerResults[0].conns.map((conn) => conn.id)).toEqual(["c1", "c2"]);
  });

  it("统计数字按搜索结果、来源和状态范围级联", () => {
    const groups = groupConnectionsByProvider([
      { id: "c1", provider: "codex", name: "Alpha", isActive: true },
      { id: "c2", provider: "codex", name: "Beta", isActive: true },
      { id: "f1", provider: "funtoken-api", name: "Gamma", isActive: true },
    ]);
    const quotaData = {
      c1: { quotas: [{ name: "Session", total: 100, used: 95, remainingPercentage: 5 }] },
      c2: { quotas: [{ name: "Session", total: 100, used: 10, remainingPercentage: 90 }] },
      f1: { quotas: [{ name: "Session", total: 100, used: 10, remainingPercentage: 90 }] },
    };

    const searchResults = searchQuotaGroups(groups, "alpha", (provider) => provider);
    expect(
      getQuotaSummaryConnections(searchResults, "all", "all", quotaData, {}).map((conn) => conn.id),
    ).toEqual(["c1"]);

    const criticalResults = getQuotaSummaryConnections(groups, "builtin", "critical", quotaData, {});
    expect(criticalResults.map((conn) => conn.id)).toEqual(["c1"]);
    const browserResults = getQuotaSummaryConnections(groups, "browser", "all", quotaData, {});
    expect(browserResults.map((conn) => conn.id)).toEqual(["f1"]);
  });

  it("手动刷新覆盖可见范围和 Claude 节流，自动刷新只查询当前可见账号", () => {
    const visibleIds = new Set(["visible"]);
    const visible = { id: "visible", provider: "codex" };
    const offscreen = { id: "offscreen", provider: "codex" };
    const claude = { id: "visible", provider: "claude" };

    expect(shouldFetchQuotaConnection(visible, visibleIds, false, 1, 10)).toBe(true);
    expect(shouldFetchQuotaConnection(offscreen, visibleIds, false, 1, 10)).toBe(false);
    expect(shouldFetchQuotaConnection(visible, new Set(), false, 1, 10)).toBe(false);
    expect(shouldFetchQuotaConnection(offscreen, visibleIds, true, 1, 10)).toBe(true);
    expect(shouldFetchQuotaConnection(claude, visibleIds, false, 9, 10)).toBe(false);
    expect(shouldFetchQuotaConnection(claude, visibleIds, false, 10, 10)).toBe(true);
    expect(shouldFetchQuotaConnection(claude, visibleIds, true, 9, 10)).toBe(true);
  });

  it("默认优先显示有剩余配额的账号，按重置排序时优先显示最近将重置的账号", () => {
    const connections = [
      { id: "unknown", provider: "unknown-provider" },
      { id: "depleted", provider: "depleted-provider" },
      { id: "available", provider: "available-provider" },
    ];
    const quotaData = {
      depleted: {
        quotas: [{ name: "Session", total: 100, used: 100, remainingPercentage: 0, resetAt: new Date(Date.now() + 86_400_000).toISOString() }],
      },
      available: {
        quotas: [{ name: "Session", total: 100, used: 90, remainingPercentage: 10, resetAt: new Date(Date.now() + 172_800_000).toISOString() }],
      },
    };

    expect(sortVisibleConnections(connections, quotaData, false, "all", "default").map((conn) => conn.id))
      .toEqual(["available", "depleted", "unknown"]);
    expect(sortVisibleConnections(connections, quotaData, true, "all", "default").map((conn) => conn.id))
      .toEqual(["depleted", "available", "unknown"]);
  });

  it("row 模式下余额副账本紧跟主余额左对齐且不渲染圆环，多模型超过3项完整平铺", async () => {
    await setTestLocale("zh-CN");
    const balanceHtml = renderToStaticMarkup(
      <QuotaDialPanel
        layout="row"
        quotas={[
          { name: "Available Balance", total: 50.4828, remaining: 50.4828, isCreditBalance: true, currency: "CNY" },
          { name: "Frozen Balance", total: 0, remaining: 0, isCreditBalance: true, currency: "CNY" },
          { name: "Total Recharged", total: 2.6, remaining: 2.6, isCreditBalance: true, currency: "CNY" },
          { name: "Total Consumed", total: 0.7172, remaining: 0.7172, isCreditBalance: true, currency: "CNY" },
        ]}
      />,
    );
    expect(balanceHtml).toContain("50.4828");
    expect(balanceHtml).toContain("可用余额");
    expect(balanceHtml).toContain("冻结余额");
    expect(balanceHtml).toContain("累计充值");
    expect(balanceHtml).toContain("累计消费");
    expect(balanceHtml).not.toContain("stroke-dasharray");

    const multiModelQuotas = Array.from({ length: 9 }, (_, i) => ({
      name: `Model-${i + 1}`,
      used: (i + 1) * 5,
      total: 100,
      remainingPercentage: 100 - (i + 1) * 5,
    }));
    const rowsHtml = renderToStaticMarkup(
      <QuotaDialPanel
        layout="row"
        quotas={multiModelQuotas}
        onHideQuota={() => {}}
      />,
    );
    // All 9 models are rendered directly without card-internal pagination
    for (let i = 1; i <= 9; i++) {
      expect(rowsHtml).toContain(`Model-${i}`);
    }
    expect(rowsHtml).toContain("@[600px]:grid-cols-3");
    expect(rowsHtml).not.toContain("Page 1");

    const errorRowHtml = renderToStaticMarkup(
      <QuotaDialPanel layout="row" quotas={[]} error="Upstream timeout" />,
    );
    expect(errorRowHtml).toContain("Upstream timeout");
    expect(errorRowHtml).not.toContain("bg-danger-soft");

    const msgRowHtml = renderToStaticMarkup(
      <QuotaDialPanel layout="row" quotas={[]} message="perrequest" noteType="perrequest" />,
    );
    const localizedNote = translate("Usage is metered per request instead of a quota");
    expect(localizedNote).not.toBe("Usage is metered per request instead of a quota");
    expect(msgRowHtml).toContain(localizedNote);
    expect(msgRowHtml).not.toContain("bg-surface-2");
  });

  it("SummaryBar 使用匹配账号、告急和查询异常三个只读统计", async () => {
    await setTestLocale("zh-CN");
    const todayIso = new Date().toISOString();
    const summaryHtml = renderToStaticMarkup(
      <QuotaSummaryBar
        connections={[
          { id: "a1", provider: "codex", isActive: true },
          { id: "a2", provider: "claude", isActive: true },
          { id: "a3", provider: "codex", isActive: false },
          { id: "a4", provider: "u1s1-cn", isActive: true },
          { id: "a5", provider: "funtoken-api", isActive: true },
        ]}
        quotaData={{
          a1: { quotas: [{ name: "Session", used: 95, total: 100, remainingPercentage: 5 }] },
          a2: {
            quotas: [
              { name: "Session", used: 55, total: 100, remainingPercentage: 45, resetAt: null },
              { name: "Weekly", used: 50, total: 100, remainingPercentage: 50, resetAt: todayIso },
            ],
          },
          // Disabled connection with cached error must not pollute summary counters
          a3: { quotas: [] },
          a4: {
            quotas: [
              { name: "Available Balance", used: 0, total: 0, remaining: 0, isCreditBalance: true, currency: "USD" },
              { name: "登录打卡赠送", used: 0, total: 2000000, remaining: 2000000, remainingPercentage: 100 },
            ],
          },
          a5: {
            quotas: [
              { name: "Available Balance", used: 0, total: 0, remaining: 0, isCreditBalance: true, currency: "CNY" },
            ],
          },
        }}
        errors={{ a2: "Query failed", a3: "Cached error on disabled account" }}
      />,
    );
    expect(summaryHtml).not.toContain("<button");
    expect(summaryHtml).toContain("告急");
    expect(summaryHtml).toContain(">5</div><div class=\"mt-0.5 truncate text-[11px] text-text-muted\">匹配账号</div>");
    expect(summaryHtml).toContain(">2</div><div class=\"mt-0.5 truncate text-[11px] text-text-muted\">告急</div>");
    expect(summaryHtml).toContain(">1</div><div class=\"mt-0.5 truncate text-[11px] text-text-muted\">查询异常</div>");

    const limitsSource = readFileSync(
      join(REPO, "src/panel/pages/dashboard/usage/components/ProviderLimits/index.tsx"),
      "utf8",
    );
    const layoutSource = readFileSync(
      join(REPO, "src/shared/components/layouts/DashboardLayout.tsx"),
      "utf8",
    );
    expect(limitsSource).toContain('data-testid="quota-sticky-toolbar"');
    expect(limitsSource).toContain('data-testid="quota-scroll-workspace"');
    expect(limitsSource).toContain("shrink-0 border-b border-border-subtle/80 bg-bg");
    expect(limitsSource).toContain("flex-1 min-h-0 overflow-y-auto custom-scrollbar");
    expect(limitsSource).toContain("xl:sticky xl:top-5");
    expect(layoutSource).toContain('pathname === "/dashboard/quota-query"');
  });

  it("左侧导航栏与底部分页栏在中文环境下渲染三类来源和 5 条/页选项", async () => {
    await setTestLocale("zh-CN");
    const sidebarHtml = renderToStaticMarkup(
      <QuotaSidebar
        accountFilter="active"
        accountCounts={{ all: 10, active: 8, inactive: 2 }}
        onAccountFilterChange={() => {}}
        view="all"
        sourceCounts={{ all: 10, builtin: 8, browser: 2, local_agent: 0 }}
        onViewChange={() => {}}
        statusFilter="all"
        statusCounts={{ critical: 3, "query-error": 2 }}
        onStatusFilterChange={() => {}}
      />,
    );
    expect(sidebarHtml).toContain("内置供应商");
    expect(sidebarHtml).toContain("浏览器授权");
    expect(sidebarHtml).toContain("本地 Agent");
    expect(sidebarHtml).not.toContain("规划");
    expect(sidebarHtml).not.toContain("当前页");
    expect(sidebarHtml).not.toContain("运维操作");

    const pagerHtml = renderToStaticMarkup(
      <QuotaPaginationBar
        slice={{ items: [], page: 1, totalPages: 3, total: 12, start: 1, end: 5 }}
        pageSize={5}
        onPageChange={() => {}}
        onPageSizeChange={() => {}}
      />,
    );
    expect(pagerHtml).toContain("显示 1-5 / 共 12 条");
    expect(pagerHtml).toContain("5 条 / 页");
    expect(pagerHtml).toContain("上一页");
    expect(pagerHtml).toContain("下一页");
  });

  it("identifies Kimi Code free tier tooltip and wires FREE warning badge in ProviderLimits", async () => {
    await setTestLocale("zh-CN");
    expect(
      getKimiFreeTierTooltip(
        { id: "local-agent-kimicode", provider: "local-agent-kimicode", localAgentId: "kimicode" },
        { plan: "free", raw: { membershipLevel: "LEVEL_FREE" } },
      ),
    ).toBe("当前套餐暂不支持Kimi模型");
    expect(
      getKimiFreeTierTooltip(
        { id: "kimi-1", provider: "kimi" },
        { plan: "free" },
      ),
    ).toBe("当前套餐暂不支持Kimi模型");
    expect(
      getKimiFreeTierTooltip(
        { id: "local-agent-kimicode", provider: "local-agent-kimicode", localAgentId: "kimicode" },
        { plan: "Moderato", raw: { membershipLevel: "LEVEL_BASIC" } },
      ),
    ).toBeNull();
    expect(
      getKimiFreeTierTooltip(
        { id: "codex-1", provider: "codex" },
        { plan: "free", raw: { membershipLevel: "LEVEL_FREE" } },
      ),
    ).toBeNull();

    const limitsSource = readFileSync(
      join(REPO, "src/panel/pages/dashboard/usage/components/ProviderLimits/index.tsx"),
      "utf8",
    );
    expect(limitsSource).toContain("renderKimiFreeBadge");
    expect(limitsSource).toContain("getKimiFreeTierTooltip");
    expect(limitsSource).toContain("FREE");
  });

  it("renders WorkBuddy credit group names, exact remaining counts, and reset dates in row layout", async () => {
    await setTestLocale("zh-CN");
    const dialHtml = renderToStaticMarkup(
      <QuotaDialPanel
        layout="row"
        quotas={[
          {
            name: "套餐基础积分",
            used: 0,
            total: 100,
            remaining: 100,
            remainingPercentage: 100,
            actualTotal: 500,
            actualRemaining: 500,
            actualUsed: 0,
            resetAt: new Date("2026-12-31T23:59:59").toISOString(),
            isCreditBalance: false,
          },
          {
            name: "平台奖励积分",
            used: 0,
            total: 100,
            remaining: 100,
            remainingPercentage: 100,
            actualTotal: 3156,
            actualRemaining: 3156,
            actualUsed: 0,
            resetAt: new Date("2026-12-05T00:42:19").toISOString(),
            isCreditBalance: false,
          },
        ]}
      />,
    );
    expect(dialHtml).toContain("套餐基础积分");
    expect(dialHtml).toContain("500 / 500");
    expect(dialHtml).toContain("12-31 23:59");
    expect(dialHtml).toContain("平台奖励积分");
    expect(dialHtml).toContain("3156 / 3156");
    expect(dialHtml).toContain("12-05 00:42");
    expect(dialHtml).not.toContain("暂未触发");
  });

  it("renders merged Trae entitlement pack counts alongside balances and expiry dates", async () => {
    await setTestLocale("zh-CN");
    const dialHtml = renderToStaticMarkup(
      <QuotaDialPanel
        layout="row"
        quotas={[
          {
            name: "每日签到",
            used: 0,
            total: 100,
            remaining: 100,
            remainingPercentage: 100,
            actualTotal: 3100,
            actualRemaining: 3100,
            packCount: 31,
            resetAt: new Date("2026-12-05T00:00:58").toISOString(),
            isCreditBalance: false,
          },
          {
            name: "每月登录赠送",
            used: 0,
            total: 100,
            remaining: 100,
            remainingPercentage: 100,
            actualTotal: 500,
            actualRemaining: 500,
            resetAt: new Date("2026-12-31T23:59:59").toISOString(),
            isCreditBalance: false,
          },
        ]}
      />,
    );
    expect(dialHtml).toContain("每日签到");
    expect(dialHtml).toContain("3100 / 3100");
    expect(dialHtml).toContain("共 31 笔");
    expect(dialHtml).toContain("每月登录赠送");
    expect(dialHtml).toContain("500 / 500");
    expect(dialHtml).toContain("12-31 23:59");
  });

  it("preserves cached WorkBuddy quotas across offline refreshes and clears stale daily check-ins on a new day", async () => {
    await setTestLocale("zh-CN");
    const cachedWorkbuddy = {
      quotas: [{ name: "套餐基础积分", used: 0, total: 100, remaining: 100, remainingPercentage: 100, actualTotal: 500, actualRemaining: 500 }],
      cachedAt: "2026-12-04T08:00:00.000Z",
      raw: { checkin: { done: true }, checkinDate: "2026-12-04" },
    };
    const offlineIncoming = {
      quotas: [],
      noteType: "noquota",
      raw: { checkin: { done: false }, clientOffline: true },
    };

    const refreshed = mergeLocalAgentQuotaSnapshot(cachedWorkbuddy, {
      quotas: cachedWorkbuddy.quotas,
      raw: { checkin: { done: false } },
    }, "2026-12-04");
    expect(refreshed.raw?.checkin?.done).toBe(true);
    expect(refreshed.raw?.checkinDate).toBe("2026-12-04");
    const expired = mergeLocalAgentQuotaSnapshot(null, refreshed, "2026-12-05");
    expect(expired.raw?.checkin?.done).toBe(false);

    const sameDay = mergeLocalAgentQuotaSnapshot(cachedWorkbuddy, offlineIncoming, "2026-12-04");
    expect(sameDay.quotas).toHaveLength(1);
    expect(sameDay.isCachedSnapshot).toBe(true);
    expect(sameDay.cachedAt).toBe("2026-12-04T08:00:00.000Z");
    expect(sameDay.raw?.checkin?.done).toBe(true);
    expect(sameDay.raw?.clientOffline).toBe(true);
    const workbuddy = [{ id: "local-agent-workbuddy_cn" }];
    expect(matchesQuotaStatusFilter("query-error", workbuddy, { [workbuddy[0].id]: sameDay }, {}))
      .toBe(false);
    expect(getClientOfflineBadgeInfo(sameDay)).toEqual({
      label: "已缓存",
      tooltip: "WorkBuddy 客户端未运行，当前展示上次缓存；打开 WorkBuddy 后可刷新或签到",
    });

    const nextDay = mergeLocalAgentQuotaSnapshot(cachedWorkbuddy, offlineIncoming, "2026-12-05");
    expect(nextDay.quotas).toHaveLength(1);
    expect(nextDay.raw?.checkin?.done).toBe(false);

    const noPriorCache = mergeLocalAgentQuotaSnapshot(null, offlineIncoming, "2026-12-04");
    expect(noPriorCache.quotas).toEqual([]);
    expect(matchesQuotaStatusFilter("query-error", workbuddy, { [workbuddy[0].id]: noPriorCache }, {}))
      .toBe(true);
    expect(getQuotaAccountStatus({ id: "local-agent-workbuddy_cn" }, noPriorCache, null)).toEqual({
      label: "客户端未运行",
      tone: "warn",
    });
    expect(getClientOfflineBadgeInfo(noPriorCache)).toBeNull();

    const offlineHtml = renderToStaticMarkup(
      <QuotaDialPanel layout="row" quotas={[]} clientOffline={true} />,
    );
    expect(offlineHtml).toContain("WorkBuddy 客户端未运行，请先打开 WorkBuddy 后刷新");
  });

  it("Codex 配额显示明确重置时间并展示重置卡数量、有效期与使用按钮", async () => {
    await setTestLocale("zh-CN");
    const dialHtml = renderToStaticMarkup(
      <QuotaDialPanel
        layout="row"
        timeKind="explicit-reset"
        quotas={[
          { name: "Weekly", used: 39, total: 100, remaining: 61, remainingPercentage: 61, resetAt: new Date("2026-12-10T15:38:00").toISOString() },
          { name: "5h", used: 100, total: 100, remaining: 0, remainingPercentage: 0, resetAt: new Date("2026-12-05T03:37:00").toISOString() },
          { name: "Review (5h)", used: 0, total: 100, remaining: 100, remainingPercentage: 100, resetAt: null },
        ]}
      />,
    );
    expect(dialHtml).toContain("周配额");
    expect(dialHtml).toContain("重置时间 12-10 15:38");
    expect(dialHtml).toContain("5小时");
    expect(dialHtml).toContain("重置时间 12-05 03:37");
    expect(dialHtml).toContain("暂未触发");

    const oneCardHtml = renderToStaticMarkup(
      <CodexResetCreditsBar
        quota={{
          quotas: [],
          raw: {
            resetCredits: {
              availableCount: 1,
              expiresAt: "2099-12-26T13:30:00+08:00",
              credits: [{ status: "available", expiresAt: "2099-12-26T13:30:00+08:00" }],
            },
          },
        }}
        onUseCredit={() => {}}
        onViewDetails={() => {}}
      />,
    );
    expect(oneCardHtml).toContain("1 张重置卡");
    expect(oneCardHtml).toContain("前有效");
    expect(oneCardHtml).toContain("不会自动使用");
    expect(oneCardHtml).toContain("用 1 张");
    expect(oneCardHtml).not.toContain("用一张...");

    const zeroCardHtml = renderToStaticMarkup(
      <CodexResetCreditsBar
        quota={{
          quotas: [],
          raw: { resetCredits: { availableCount: 0, credits: [] } },
        }}
        onUseCredit={() => {}}
        onViewDetails={() => {}}
      />,
    );
    expect(zeroCardHtml).toContain("0 张重置卡");
    expect(zeroCardHtml).not.toContain("不会自动使用");
    expect(zeroCardHtml).not.toContain("用 1 张");
  });

  it("ZCode 在暂无法解密实时凭据时保留已缓存配额，且供应商详情与弹窗暗黑背景对齐全局中性暗黑", () => {
    const prevZcode = {
      quotas: [{ name: "ZCODE WEEKEND BUILD · GLM-5.4", used: 25, total: 100, remainingPercentage: 75 }],
      cachedAt: "2026-12-04T15:00:00.000Z",
      raw: { pendingPlans: [{ name: "Next Plan", startsAt: "2099-01-01T00:00:00Z" }] },
    };
    const merged = mergeLocalAgentQuotaSnapshot(prevZcode, {
      quotas: [],
      noteType: "credentials",
      raw: { preserveCached: true },
    });
    expect(merged.isCachedSnapshot).toBe(true);
    expect(merged.quotas).toHaveLength(1);
    expect(merged.raw?.pendingPlans).toHaveLength(1);
    expect(merged.raw?.clientOffline).toBe(false);

    const auroraCss = readFileSync(
      join(REPO, "src/panel/pages/dashboard/providers/[id]/provider-aurora.css"),
      "utf8",
    );
    const modalCss = readFileSync(join(REPO, "src/shared/components/pa-modal.css"), "utf8");
    const modalDarkCss = modalCss.slice(0, modalCss.indexOf(":root:not(.dark)"));

    expect(auroraCss).toContain("--color-bg: #1a1a1a;");
    expect(auroraCss).toContain("--color-surface: #262626;");
    expect(auroraCss).not.toContain("#070a0c");
    expect(auroraCss).not.toContain("#101619");
    expect(modalDarkCss).toContain("background: #262626 !important;");
    expect(modalDarkCss).not.toContain("#12191d");
    expect(modalDarkCss).not.toContain("#0d1316");
  });

  it("keeps WorkBuddy desktop and browser mode snapshots isolated and localizes auth modal", async () => {
    await setTestLocale("zh-CN");
    const desktopSnapshot = {
      quotas: [{ name: "套餐基础积分", used: 0, total: 100, remaining: 100, remainingPercentage: 100 }],
      cachedAt: "2026-12-05T10:00:00.000Z",
      raw: {
        clientOffline: false,
        checkin: { done: true },
        checkinDate: "2026-12-05",
        workbuddyAuth: { mode: "desktop" as const, authorized: false, expired: false, accountLabel: null },
      },
    };
    const sameModeOfflineIncoming = {
      quotas: [],
      noteType: "noquota",
      raw: {
        clientOffline: true,
        workbuddyAuth: { mode: "desktop" as const, authorized: false, expired: false, accountLabel: null },
      },
    };

    const mergedSameMode = mergeLocalAgentQuotaSnapshot(desktopSnapshot, sameModeOfflineIncoming, "2026-12-05");
    expect(mergedSameMode.quotas).toHaveLength(1);
    expect(mergedSameMode.isCachedSnapshot).toBe(true);
    expect(mergedSameMode.raw?.clientOffline).toBe(true);
    expect(mergedSameMode.raw?.workbuddyAuth?.mode).toBe("desktop");

    const crossModeBrowserIncoming = {
      quotas: [],
      noteType: "credentials",
      message: "auth",
      raw: {
        clientOffline: false,
        preserveCached: true,
        workbuddyAuth: { mode: "browser" as const, authorized: false, expired: false, accountLabel: null },
      },
    };

    const switched = mergeLocalAgentQuotaSnapshot(desktopSnapshot, crossModeBrowserIncoming, "2026-12-05");
    expect(switched.quotas).toHaveLength(0);
    expect(switched.isCachedSnapshot).toBeUndefined();
    expect(switched.raw?.workbuddyAuth?.mode).toBe("browser");
    expect(switched.raw?.checkin).toBeUndefined();

    const crossModeWithBrowserQuota = {
      quotas: [{ name: "浏览器账户积分", used: 0, total: 50, remaining: 50, remainingPercentage: 100 }],
      raw: {
        clientOffline: false,
        checkin: { done: false },
        checkinDate: null,
        workbuddyAuth: { mode: "browser" as const, authorized: true, expired: false, accountLabel: "Bob" },
      },
    };
    const switchedWithQuota = mergeLocalAgentQuotaSnapshot(
      desktopSnapshot,
      crossModeWithBrowserQuota,
      "2026-12-05",
    );
    expect(switchedWithQuota.raw?.checkin?.done).toBe(false);
    expect(switchedWithQuota.raw?.workbuddyAuth?.accountLabel).toBe("Bob");

    const modalHtml = renderToStaticMarkup(
      <WorkBuddyAuthModal
        isOpen={true}
        tool="workbuddy_cn"
        toolLabel="WorkBuddy"
        onSuccess={() => {}}
        onClose={() => {}}
      />,
    );
    expect(modalHtml).toContain("浏览器授权 · WorkBuddy");
    expect(modalHtml).toContain("在浏览器中登录一次 WorkBuddy 即可。Orlaya 将保存独立授权凭证，在浏览器免客户端模式下直接查询配额与执行签到。");
    expect(modalHtml).not.toContain("自动为您执行今日签到");
    expect(modalHtml).toContain("正在准备 WorkBuddy 登录页面…");
  });

  it("isolates MiniMax modes, clears stale checkin on auth rejection, renders ledger expiry credits, and localizes MiniMax auth modal", async () => {
    await setTestLocale("zh-CN");
    const prevDesktopSnapshot = {
      quotas: [{ name: "Credits", used: 28.5, total: 100, remaining: 71.5, remainingPercentage: 71.5 }],
      raw: {
        clientOffline: false,
        checkin: { done: true },
        checkinDate: "2026-12-07",
        minimaxAuth: { mode: "desktop" as const, authorized: false, expired: false, accountLabel: null },
      },
    };
    const authRejectedSameMode = {
      quotas: [],
      noteType: "auth",
      message: "auth",
      raw: {
        checkin: { done: false },
        minimaxAuth: { mode: "desktop" as const, authorized: false, expired: false, accountLabel: null },
      },
    };

    const mergedAfterAuthError = mergeLocalAgentQuotaSnapshot(
      prevDesktopSnapshot,
      authRejectedSameMode,
      "2026-12-07",
    );
    expect(mergedAfterAuthError.quotas).toHaveLength(0);
    expect(mergedAfterAuthError.raw?.checkin?.done).toBe(false);
    expect(mergedAfterAuthError.raw?.checkinDate).toBeNull();

    const switchedToBrowser = mergeLocalAgentQuotaSnapshot(
      prevDesktopSnapshot,
      {
        quotas: [],
        noteType: "credentials",
        message: "credentials",
        raw: {
          minimaxAuth: { mode: "browser" as const, authorized: false, expired: false, site: "cn" as const },
        },
      },
      "2026-12-07",
    );
    expect(switchedToBrowser.quotas).toHaveLength(0);
    expect(switchedToBrowser.raw?.minimaxAuth?.mode).toBe("browser");
    expect(switchedToBrowser.raw?.checkin).toBeUndefined();

    // The expiry label only says "most recent expiry" while the timestamp is
    // still in the future, so the fixture is anchored a few days ahead of the
    // run instead of to a fixed calendar day that ages out
    const expiryDay = new Date();
    expiryDay.setDate(expiryDay.getDate() + 3);
    expiryDay.setHours(0, 0, 0, 0);
    const pad = (value: number) => String(value).padStart(2, "0");
    const expiryLabel = `${pad(expiryDay.getMonth() + 1)}-${pad(expiryDay.getDate())} 00:00`;

    const creditsHtml = renderToStaticMarkup(
      <QuotaDialPanel
        layout="row"
        preferBars={true}
        amountFirst={true}
        timeKind="expiry"
        quotas={[
          {
            id: "credits",
            name: "Account credits",
            used: 28.5,
            total: 100,
            remaining: 71.5,
            remainingPercentage: 71.5,
            actualTotal: 16800,
            actualRemaining: 12015.29,
            actualUsed: 4784.71,
            resetAt: expiryDay.toISOString(),
            expiringRemaining: 15.29,
            isCreditBalance: false,
          },
        ]}
      />,
    );
    expect(creditsHtml).toContain("12015.29 / 16800 积分");
    expect(creditsHtml).not.toContain("12K / 16.8K");
    expect(creditsHtml).toContain("账户积分");
    expect(creditsHtml).toContain(`最近过期 ${expiryLabel} · 约 15.29 积分`);

    const modalHtml = renderToStaticMarkup(
      <MiniMaxAuthModal
        isOpen={true}
        toolLabel="MiniMax Code"
        initialSite="cn"
        onSuccess={() => {}}
        onClose={() => {}}
      />,
    );
    expect(modalHtml).toContain("浏览器授权 · MiniMax Code");
    expect(modalHtml).toContain("中国站 (minimaxi.com)");
    expect(modalHtml).toContain("国际站 (minimax.io)");
    expect(modalHtml).toContain("正在获取 MiniMax 授权码…");
  });

  it("缓存配额页面连接快照并在冷启动加载中渲染骨架占位", async () => {
    await setTestLocale("zh-CN");
    clearQuotaConnectionsSnapshot();
    expect(getQuotaConnectionsSnapshot()).toBeNull();

    setQuotaConnectionsSnapshot({
      connections: [{ id: "conn-1", provider: "codex", isActive: true }],
      totals: { eligibleConnections: 1, providerFilteredConnections: 1 },
    });
    const restored = getQuotaConnectionsSnapshot();
    expect(restored?.connections).toHaveLength(1);
    expect(restored?.connections[0].id).toBe("conn-1");
    expect(restored?.totals.eligibleConnections).toBe(1);

    const quotaMap = {
      "conn-1": { quotas: [{ name: "5h", remainingPercentage: 80 }], cachedAt: new Date().toISOString() },
    };
    markQuotaConnectionFetched("conn-1");
    expect(isQuotaEntryFresh("conn-1", quotaMap, 60_000)).toBe(true);
    expect(isQuotaEntryFresh("missing-conn", quotaMap, 60_000)).toBe(false);

    clearQuotaConnectionsSnapshot();

    const summaryLoadingHtml = renderToStaticMarkup(
      <QuotaSummaryBar connections={[]} quotaData={{}} errors={{}} loading={true} />,
    );
    expect(summaryLoadingHtml).toContain("animate-pulse");
    expect(summaryLoadingHtml).not.toContain(">0<");

    const sidebarLoadingHtml = renderToStaticMarkup(
      <QuotaSidebar
        accountFilter="all"
        accountCounts={{ all: 0, active: 0, inactive: 0 }}
        onAccountFilterChange={() => {}}
        view="all"
        sourceCounts={{ all: 0, builtin: 0, browser: 0, local_agent: 0 }}
        onViewChange={() => {}}
        statusFilter="all"
        statusCounts={{ all: 0 }}
        onStatusFilterChange={() => {}}
        loading={true}
      />,
    );
    expect(sidebarLoadingHtml).toContain("animate-pulse");

    const limitsSrc = readFileSync(
      join(REPO, "src/panel/pages/dashboard/usage/components/ProviderLimits/index.tsx"),
      "utf8",
    );
    expect(limitsSrc).toContain("getQuotaConnectionsSnapshot");
    expect(limitsSrc).toContain("renderLoadingSkeleton");
    expect(limitsSrc).toContain("if (connectionsLoading && connections.length === 0)");
  });
});

it("keeps the last Antigravity reading until a live result replaces it", () => {
  const id = "local-agent-antigravity";
  const live = { quotas: [{ remainingPercentage: 75 }], cachedAt: new Date().toISOString() };
  const stale = mergeAntigravityQuota(live, { quotas: [] });
  expect(stale).toEqual({ ...live, isCachedSnapshot: true });
  expect(isQuotaEntryFresh(id, { [id]: stale })).toBe(false);
  expect(isQuotaEntryFresh(id, { [id]: { ...live, quotas: [] } })).toBe(false);
  expect(mergeAntigravityQuota(stale, { quotas: [{ remainingPercentage: 0 }] }))
    .toEqual({ quotas: [{ remainingPercentage: 0 }] });
  expect(mergeAntigravityQuota(undefined, { quotas: [] }).noteType).toBe("unavailable");
});
