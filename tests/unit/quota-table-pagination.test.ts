import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import {
  DEFAULT_QUOTA_TABLE_PAGE_SIZE as DEFAULT_PAGE_SIZE,
  calculateQuotaPagination,
} from "@/panel/pages/dashboard/usage/components/ProviderLimits/utils.ts";
import { translateDynamicPatterns } from "@/i18n/runtime.js";

const REPO_ROOT = new URL("../../", import.meta.url);
const LIMITS_DIR = "src/panel/pages/dashboard/usage/components/ProviderLimits";
const QUOTA_DIAL_PANEL_PATH = new URL(`${LIMITS_DIR}/QuotaDialPanel.tsx`, REPO_ROOT);
const QUOTA_RING_PATH = new URL(`${LIMITS_DIR}/QuotaRing.tsx`, REPO_ROOT);
const LIMITS_INDEX_PATH = new URL(`${LIMITS_DIR}/index.tsx`, REPO_ROOT);

describe("配额表格每页展示条数与单行翻页工具栏重构测试", () => {
  it("默认每页展示条数配置为 3 条", () => {
    // 验证默认每页展示条数常量与计算结果
    expect(DEFAULT_PAGE_SIZE).toBe(3);
    const pagination = calculateQuotaPagination(12);
    expect(pagination.effectivePageSize).toBe(3);
  });

  it("12个配额数据下正确划分为4页并计算起止范围与边界防御", () => {
    const totalCount = 12;

    // 第 1 页：展示 1-3
    const page1 = calculateQuotaPagination(totalCount, 3, 1);
    expect(page1.totalPages).toBe(4);
    expect(page1.pageStart).toBe(1);
    expect(page1.pageEnd).toBe(3);

    // 第 2 页：展示 4-6
    const page2 = calculateQuotaPagination(totalCount, 3, 2);
    expect(page2.pageStart).toBe(4);
    expect(page2.pageEnd).toBe(6);

    // 第 3 页：展示 7-9
    const page3 = calculateQuotaPagination(totalCount, 3, 3);
    expect(page3.pageStart).toBe(7);
    expect(page3.pageEnd).toBe(9);

    // 第 4 页：展示 10-12
    const page4 = calculateQuotaPagination(totalCount, 3, 4);
    expect(page4.pageStart).toBe(10);
    expect(page4.pageEnd).toBe(12);

    // 边界与防御：页码超限时安全收敛
    const overflowPage = calculateQuotaPagination(totalCount, 3, 99);
    expect(overflowPage.pageStart).toBe(10);
    expect(overflowPage.pageEnd).toBe(12);

    // 0 个配额边界
    const zeroPage = calculateQuotaPagination(0, 3, 1);
    expect(zeroPage.totalPages).toBe(1);
    expect(zeroPage.pageStart).toBe(0);
    expect(zeroPage.pageEnd).toBe(0);
  });

  it("翻页文本能够通过多语言运行时准确转换且格式规范", () => {
    // 分页摘要在简体中文与繁体中文环境下的翻译
    const zhCnShowing = translateDynamicPatterns("Showing 1-3 of 12", "zh-CN");
    const zhTwShowing = translateDynamicPatterns("Showing 1-3 of 12", "zh-TW");
    expect(zhCnShowing).toBe("显示 1-3 / 共 12 条");
    expect(zhTwShowing).toBe("顯示 1-3 / 共 12 條");

    // 页码提示在简体中文与繁体中文环境下的翻译
    const zhCnPage = translateDynamicPatterns("Page 1 / 4", "zh-CN");
    const zhTwPage = translateDynamicPatterns("Page 1 / 4", "zh-TW");
    expect(zhCnPage).toBe("第 1 / 4 页");
    expect(zhTwPage).toBe("第 1 / 4 頁");
  });

  it("配额仪表盘用环形表盘展示主额度并把其余额度降级为细条", () => {
    const panelSource = readFileSync(QUOTA_DIAL_PANEL_PATH, "utf8");
    const ringSource = readFileSync(QUOTA_RING_PATH, "utf8");

    // The main quota uses the ring dial, the rest are listed as thin bars
    expect(panelSource).toContain("QuotaRing");
    expect(panelSource).toContain("getRemainingPercentage");
    expect(ringSource).toContain("strokeDashoffset");
    expect(ringSource).toContain("strokeDasharray");

    // Credit-balance quotas show the amount instead of a progress bar
    expect(panelSource).toContain("isCreditBalanceQuota");
    expect(panelSource).toContain("Account balance");
  });

  it("列表页只渲染一次供应商说明文案", () => {
    const indexSource = readFileSync(LIMITS_INDEX_PATH, "utf8");

    // The note text is rendered by the dashboard component, the table does not repeat it
    expect(indexSource).toContain("<QuotaDialPanel");
    expect(indexSource).not.toMatch(/\{quota\?\.message && !error && !isLoading &&/);
  });

  it("本地 Agent 与内置供应商的配额行一律使用条形布局", () => {
    const indexSource = readFileSync(LIMITS_INDEX_PATH, "utf8");

    // Local-agent and built-in rows opt into the bar layout so no provider falls back to the ring gauge
    expect(indexSource).toContain('conn.authType === "local_agent"');
    expect(indexSource).toContain('getQuotaSource(conn.provider) === "builtin"');
    expect(indexSource).toContain("preferBars={isLocalAgentRow || isBuiltinProvider ||");
  });
});
