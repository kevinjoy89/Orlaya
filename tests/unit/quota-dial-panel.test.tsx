import { describe, it, expect, afterEach } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import QuotaDialPanel from "@/panel/pages/dashboard/usage/components/ProviderLimits/QuotaDialPanel.tsx";
import { reloadTranslations } from "@/i18n/runtime.js";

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

describe("配额仪表盘渲染测试", () => {
  afterEach(async () => {
    await setTestLocale("en");
    (globalThis as any).document = origDocument;
    (globalThis as any).fetch = origFetch;
  });

  it("多额度账号渲染主环与副条，且每个额度都出现", () => {
    const html = renderToStaticMarkup(
      <QuotaDialPanel
        quotas={[
          { name: "5 小时额度", used: 18, total: 100, remainingPercentage: 82, resetAt: null },
          { name: "周额度", used: 66, total: 100, remainingPercentage: 34, resetAt: null },
          { name: "月额度", used: 88, total: 100, remainingPercentage: 12, resetAt: null },
        ]}
      />,
    );

    // The main ring takes the row with the lowest remaining percentage
    expect(html).toContain("12%");
    // Remaining quotas are listed as thin bars, never collapsed
    expect(html).toContain("5 小时额度");
    expect(html).toContain("周额度");
    expect(html).toContain("月额度");
    expect(html).toContain("82%");
    expect(html).toContain("34%");
    // The ring dial is drawn with an SVG circle
    expect(html).toContain("stroke-dasharray");
  });

  it("余额型额度渲染为金额而不是进度条", () => {
    const html = renderToStaticMarkup(
      <QuotaDialPanel
        quotas={[
          { name: "Balance (CNY)", used: 0, total: 23.61, isCreditBalance: true, currency: "CNY" },
        ]}
      />,
    );

    expect(html).toContain("23.61");
    expect(html).toContain("CNY");
    expect(html).not.toContain("stroke-dasharray");
  });

  it("多余额型账号（如星驰API）按可用/冻结/专属余额与 USD 单位渲染，不出现圆环", async () => {
    await setTestLocale("zh-CN");
    const html = renderToStaticMarkup(
      <QuotaDialPanel
        quotas={[
          { name: "Available Balance", used: 0, total: 12.5, remaining: 12.5, isCreditBalance: true, currency: "USD" },
          { id: "frozen_balance", name: "Frozen Balance", used: 0, total: 1.25, remaining: 1.25, isCreditBalance: true, currency: "USD" },
          { name: "Dedicated Balance", used: 0, total: 8.75, remaining: 8.75, isCreditBalance: true, currency: "USD" },
        ]}
      />,
    );

    expect(html).toContain("12.50");
    expect(html).toContain("1.25");
    expect(html).toContain("8.75");
    expect(html).toContain("USD");
    expect(html).toContain("grid-cols-2");
    expect(html).toContain("可用余额");
    expect(html).toContain("冻结余额");
    expect(html).toContain("专属余额");
    expect(html).not.toContain("stroke-dasharray");
  });

  it("四项余额（如 FunTokenAPI）将三个次要项水平排列并展示累计充值", async () => {
    await setTestLocale("zh-CN");
    const html = renderToStaticMarkup(
      <QuotaDialPanel
        quotas={[
          { name: "Available Balance", used: 0, total: 50.4828, remaining: 50.4828, isCreditBalance: true, currency: "CNY" },
          { id: "frozen_balance", name: "Frozen Balance", used: 0, total: 0, remaining: 0, isCreditBalance: true, currency: "CNY" },
          { name: "Total Recharged", used: 0, total: 2.6, remaining: 2.6, isCreditBalance: true, currency: "CNY" },
          { name: "Total Consumed", used: 0, total: 0.7172, remaining: 0.7172, isCreditBalance: true, currency: "CNY" },
        ]}
      />,
    );

    expect(html).toContain("grid-cols-3");
    expect(html).toContain("50.4828");
    expect(html).toContain("2.60");
    expect(html).toContain("0.7172");
    expect(html).toContain("CNY");
    expect(html).toContain("可用余额");
    expect(html).toContain("冻结余额");
    expect(html).toContain("累计充值");
    expect(html).toContain("累计消费");
    expect(html.indexOf("冻结余额")).toBeLessThan(html.indexOf("累计充值"));
    expect(html.indexOf("累计充值")).toBeLessThan(html.indexOf("累计消费"));
  });

  it("错误提示框对 error 文案正确应用 i18n 翻译", async () => {
    await setTestLocale("zh-CN");
    const html = renderToStaticMarkup(
      <QuotaDialPanel error="already checked in today" />,
    );
    expect(html).toContain("今日已签到");
    expect(html).not.toContain("already checked in today");

    const httpHtml = renderToStaticMarkup(
      <QuotaDialPanel error="HTTP 409: already checked in today" />,
    );
    expect(httpHtml).toContain("HTTP 409：今日已签到");
    expect(httpHtml).not.toContain("already checked in today");

    const unauthHtml = renderToStaticMarkup(
      <QuotaDialPanel error="Unauthorized" />,
    );
    expect(unauthHtml).toContain("未授权");
    expect(unauthHtml).not.toContain("Unauthorized");
  });

  it("供应商说明渲染为本地化描述，不暴露英文原文", () => {
    const html = renderToStaticMarkup(
      <QuotaDialPanel
        quotas={[]}
        message="No usage limits reported."
        noteType="notreported"
        providerName="Ollama Cloud"
      />,
    );

    // The provider wording must not reach the UI — it stays in the console
    expect(html).not.toContain("No usage limits reported.");
    // The card shows the localized classification instead
    expect(html).toContain("Ollama Cloud");
    expect(html).toContain("did not report usage limits");
  });

  it("行模式下大额用量与到期时间不截断且避免过早三列挤压", () => {
    const html = renderToStaticMarkup(
      <QuotaDialPanel
        layout="row"
        quotas={[
          {
            name: "登录打卡赠送 × 2",
            used: 0,
            total: 4000000,
            remaining: 4000000,
            remainingPercentage: 100,
            resetAt: "2026-12-30T13:23:00+08:00",
          },
          {
            name: "连续打卡奖励",
            used: 0,
            total: 1000000,
            remaining: 1000000,
            remainingPercentage: 100,
            resetAt: "2026-12-31T09:09:00+08:00",
          },
          {
            name: "邀请赠送",
            used: 6800000,
            total: 10000000,
            remaining: 3200000,
            remainingPercentage: 32,
            resetAt: null,
          },
        ]}
      />,
    );

    expect(html).toContain("4M / 4M");
    expect(html).toContain("1M / 1M");
    expect(html).toContain("3.2M / 10M");
    expect(html).toContain("@[600px]:grid-cols-3");
    expect(html).not.toContain("@[460px]:grid-cols-3");
    expect(html).toContain("min-w-0 flex-1");
    expect(html).toContain("flex flex-wrap items-center");
    // Ensure timestamp sub-labels are not wrapped in a truncating class
    expect(html).not.toMatch(/class="mt-0\.5 truncate[^"]*">[^<]*4M \/ 4M/);
  });

  it("renders raw credit counts without K/M abbreviation across all supported locales", async () => {
    const sampleQuotas = [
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
        resetAt: "2099-12-16T00:00:00+08:00",
        expiringRemaining: 10500.75,
        isCreditBalance: false,
      },
    ];

    const expectations: Array<{
      locale: "en" | "zh-CN" | "zh-TW";
      primary: string;
      expiry: string;
    }> = [
      {
        locale: "en",
        primary: "12015.29 / 16800 credits",
        expiry: "Approx. 10500.75 credits",
      },
      {
        locale: "zh-CN",
        primary: "12015.29 / 16800 积分",
        expiry: "约 10500.75 积分",
      },
      {
        locale: "zh-TW",
        primary: "12015.29 / 16800 積分",
        expiry: "約 10500.75 積分",
      },
    ];

    for (const { locale, primary, expiry } of expectations) {
      await setTestLocale(locale);
      const html = renderToStaticMarkup(
        <QuotaDialPanel
          layout="row"
          preferBars={true}
          amountFirst={true}
          timeKind="expiry"
          quotas={sampleQuotas}
        />,
      );
      expect(html).toContain(primary);
      expect(html).toContain(expiry);
      expect(html).not.toContain("12K");
      expect(html).not.toContain("16.8K");
      expect(html).not.toContain("10.5K");

      const cycleHtml = renderToStaticMarkup(
        <QuotaDialPanel
          layout="row"
          preferBars={true}
          amountFirst={true}
          timeKind="credit-cycle"
          quotas={[
            {
              id: "credit_group_benefit",
              name: "Reward credits",
              used: 41,
              total: 100,
              remaining: 59,
              remainingPercentage: 59,
              actualTotal: 25600,
              actualRemaining: 15100.125,
              resetAt: "2099-12-20T00:00:00+08:00",
              expiringRemaining: 0.1 + 0.2,
              isCreditBalance: false,
            },
            {
              id: "fallback_credits",
              name: "Bonus credits",
              used: 2500,
              total: 15000,
              remaining: 12500,
              remainingPercentage: 83.33,
              isCreditBalance: false,
            },
          ]}
        />,
      );
      expect(cycleHtml).toContain(locale === "en" ? "15100.125 / 25600 credits" : locale === "zh-CN" ? "15100.125 / 25600 积分" : "15100.125 / 25600 積分");
      expect(cycleHtml).toContain(locale === "en" ? "0.3 credits expiring" : locale === "zh-CN" ? "0.3 积分将过期" : "0.3 積分將到期");
      expect(cycleHtml).toContain(locale === "en" ? "12500 / 15000 credits" : locale === "zh-CN" ? "12500 / 15000 积分" : "12500 / 15000 積分");
      expect(cycleHtml).not.toContain("25.6K");
      expect(cycleHtml).not.toContain("15K");
    }
  });
});
