import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import QuotaDialPanel from "@/panel/pages/dashboard/usage/components/ProviderLimits/QuotaDialPanel";
import { QuotaView, type QuotaViewProps } from "@/panel/pages/quick-panel/quota/QuotaView";
import { QUOTA_STRINGS, quotaText } from "@/panel/pages/quick-panel/quota/quotaStrings";
import { buildQuotaItems, sortQuotaItems } from "@/panel/pages/quick-panel/quota/model";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const NOW = Date.parse("2026-12-17T00:00:00.000Z");

function conn(id: string, provider = "claude", extra: Record<string, unknown> = {}) {
  return {
    id,
    provider,
    authType: "oauth",
    name: "Work Account",
    email: "work@example.org",
    isActive: true,
    ...extra,
  } as any;
}

function item(id: string, quotas: any[], extra: { provider?: string; email?: string; noteType?: string | null } = {}) {
  const [built] = buildQuotaItems([{
    connection: conn(id, extra.provider || "claude", extra.email ? { email: extra.email, name: undefined } : {}),
    quota: { quotas, noteType: extra.noteType ?? "none" },
  }]);
  return built;
}

function render(props: Partial<QuotaViewProps> = {}) {
  return renderToStaticMarkup(
    <QuotaView
      locale="en"
      accounts={[]}
      filter="all"
      onFilterChange={() => {}}
      onReauthorize={() => {}}
      now={NOW}
      {...props}
    />,
  );
}

const futureReset = "2026-12-17T01:32:00.000Z";

describe("quick panel quota view", () => {
  it("shows currency amounts without inventing a percentage or a zero balance", () => {
    const quotas = [
      { name: "Available Balance", remaining: 1.2345, currency: "CNY", isCreditBalance: true },
      { name: "Dedicated Balance", currency: "CNY", isCreditBalance: true },
    ];
    const dashboard = renderToStaticMarkup(<QuotaDialPanel quotas={quotas} />);
    const quickPanel = render({ accounts: [item("provider", quotas)] });
    for (const html of [quickPanel, dashboard]) {
      expect(html).toContain("1.2345");
      expect(html).toContain("CNY");
      expect(html).toContain("—");
      expect(html).not.toContain("0.00");
    }
    expect(quickPanel).not.toContain("qp-quota-bar-fill");
  });

  it.each([
    [0, 0, "danger"],
    [29.4, 29, "danger"],
    [29.6, 30, "warning"],
    [70, 70, "warning"],
    [71, 71, "success"],
  ] as const)("matches the dashboard label, bar and color at %s percent", (remainingPercentage, display, color) => {
    const quotas = [{ name: "session", remainingPercentage }];
    const dashboard = renderToStaticMarkup(<QuotaDialPanel quotas={quotas} layout="row" preferBars />);
    const quickPanel = render({ accounts: [item("provider", quotas)] });
    for (const html of [dashboard, quickPanel]) {
      expect(html).toContain(`>${display}%</span>`);
      expect(html).toMatch(new RegExp(`bg-${color}[^>]*width:${display}%`));
    }
  });

  it("offers all, provider account and local tool filters with the active one selected", () => {
    const html = render({
      accounts: [
        item("provider-1", [{ name: "session", remainingPercentage: 50, resetAt: futureReset }]),
        item("local-agent-codex", [{ name: "Weekly", remainingPercentage: 60, resetAt: futureReset }], {
          provider: "local-agent-codex",
        }),
      ],
    });
    expect(html).toContain('data-quota-filter="all"');
    expect(html).toContain('data-quota-filter="provider"');
    expect(html).toContain('data-quota-filter="local"');
    expect(html).toContain(">All</button>");
    expect(html).toContain(">Provider accounts</button>");
    expect(html).toContain(">Local tools</button>");
    expect(html).toMatch(/data-quota-filter="all"[^>]*aria-pressed="true"/);

    const localOnly = render({
      filter: "local",
      accounts: [
        item("provider-1", [{ name: "session", remainingPercentage: 50, resetAt: futureReset }]),
        item("local-agent-codex", [{ name: "Weekly", remainingPercentage: 60, resetAt: futureReset }], {
          provider: "local-agent-codex",
        }),
      ],
    });
    expect(localOnly).toContain('data-quota-id="local-agent-codex"');
    expect(localOnly).not.toContain('data-quota-id="provider-1"');
    expect(localOnly).toMatch(/data-quota-filter="local"[^>]*aria-pressed="true"/);

    const providerOnly = render({
      filter: "provider",
      accounts: [
        item("provider-1", [{ name: "session", remainingPercentage: 50, resetAt: futureReset }]),
        item("local-agent-codex", [{ name: "Weekly", remainingPercentage: 60, resetAt: futureReset }], {
          provider: "local-agent-codex",
        }),
      ],
    });
    expect(providerOnly).toContain('data-quota-id="provider-1"');
    expect(providerOnly).not.toContain('data-quota-id="local-agent-codex"');
  });

  it("sorts accounts by reminder priority and prints every window percentage", () => {
    const accounts = [
      item("normal", [{ name: "session", remainingPercentage: 50, resetAt: futureReset }]),
      item("unknown", [{ name: "session" }]),
      item("attention", [{ name: "session", remainingPercentage: 30, resetAt: futureReset }]),
      item("depleted", [{ name: "session", remainingPercentage: 0, resetAt: futureReset }]),
      item("tight", [{ name: "session", remainingPercentage: 9.6, resetAt: futureReset }]),
      buildQuotaItems([{ connection: conn("auth"), quota: { quotas: [], noteType: "auth" } }])[0],
    ];
    const html = render({ accounts });
    const order = ["depleted", "tight", "auth", "attention", "normal", "unknown"];
    const positions = order.map((id) => html.indexOf(`data-quota-id="${id}"`));
    expect(positions.every((pos) => pos >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(html).toContain("50%");
    expect(html).toContain("30%");
    expect(html).toContain("10%");
    expect(html).toContain("0%");
    // Unknown percentages must never be printed as zero.
    const unknownStart = html.indexOf('data-quota-id="unknown"');
    const unknownEnd = html.indexOf("</article>", unknownStart);
    const unknownMarkup = html.slice(unknownStart, unknownEnd);
    expect(unknownMarkup).not.toContain("0%");
    expect(unknownMarkup).toContain("—");
  });

  it("distinguishes recurring resets, one-time expiry, permanent validity and unknown timing", () => {
    const html = render({
      accounts: [item("mixed", [
        { name: "session", remainingPercentage: 18, resetAt: futureReset },
        { name: "Bonus Pack", remainingPercentage: 4, resetAt: "2026-12-19T05:30:00.000Z", recurring: false },
        { name: "Lifetime", remainingPercentage: 60, neverExpires: true, resetAt: null },
        { name: "Unlimited", unlimited: true },
        { name: "missing time", remainingPercentage: 20, resetAt: null },
      ])],
    });
    expect(html).toContain("Resets in 1h 32m");
    expect(html).toContain("Expires in 2d 5h 30m");
    expect(html).toContain("Never expires");
    expect(html).toContain("Unlimited");
    expect(html).toContain("Reset time unknown");
    expect(html).toContain('data-quota-kind="recurring"');
    expect(html).toContain('data-quota-kind="one_time"');
    expect(html).toContain('data-quota-kind="permanent"');
    expect(html).toContain('data-quota-kind="unknown"');
  });

  it("masks account identities by default and reveals them only when masking is off", () => {
    const accounts = [item("provider-1", [{ name: "session", remainingPercentage: 50, resetAt: futureReset }], {
      email: "work@example.org",
    })];
    const masked = render({ accounts });
    expect(masked).toContain("w***@example.org");
    expect(masked).not.toContain("work@example.org");
    expect(masked).toContain("Claude Code"); // provider display title is not account data

    const unmasked = render({ accounts, masked: false });
    expect(unmasked).toContain("work@example.org");
  });

  it("offers a re-authorize action for accounts whose authorization expired", () => {
    const accounts = [buildQuotaItems([{ connection: conn("auth"), quota: { quotas: [], noteType: "auth" } }])[0]];
    const html = render({ accounts });
    expect(html).toContain('data-quota-level="auth"');
    expect(html).toContain("Needs authorization");
    expect(html).toContain("Re-authorize in the main window");
    expect(html).toContain('data-quota-reauthorize="true"');
    expect(html).not.toContain("0%");
  });

  it("shows loading, empty, failed refresh and rate-limit notices", () => {
    expect(render({ loading: true })).toContain("Loading quotas");
    expect(render({ accounts: [] })).toContain("No quota accounts yet");
    const failed = render({ accounts: [item("a", [{ name: "session", remainingPercentage: 50 }])], failed: true });
    expect(failed).toContain("Refresh failed. Showing the last known values.");
    expect(failed).toContain("50%");
    const throttled = render({ accounts: [item("a", [{ name: "session", remainingPercentage: 50 }])], throttled: true });
    expect(throttled).toContain("Provider rate limit reached. Showing cached quotas.");
  });

  it("renders localized quota copy in Simplified Chinese and Traditional Chinese", () => {
    const base = { accounts: [], loading: true } as const;
    expect(render({ ...base, locale: "zh-CN" })).toContain("正在加载额度");
    expect(render({ ...base, locale: "zh-TW" })).toContain("正在載入額度");
    const zhFilters = render({ locale: "zh-CN", accounts: [], filter: "all" });
    expect(zhFilters).toContain("全部");
    expect(zhFilters).toContain("供应商账户");
    expect(zhFilters).toContain("本地工具");
    const twFilters = render({ locale: "zh-TW", accounts: [], filter: "all" });
    expect(twFilters).toContain("供應商帳戶");
    expect(twFilters).toContain("本機工具");

    for (const [key, entry] of Object.entries(QUOTA_STRINGS)) {
      for (const locale of ["en", "zh-CN", "zh-TW"] as const) {
        expect((entry as Record<string, string>)[locale], `${key}.${locale}`).toBeTruthy();
      }
    }
    expect(quotaText("en", "resetsIn", { time: "5m" })).toBe("Resets in 5m");
    expect(quotaText("fr" as any, "resetsIn", { time: "5m" })).toBe("Resets in 5m");
  });

  it("wires the quota page to the runtime, visibility lifecycle and main-window handoff", () => {
    const page = readFileSync(join(REPO, "src/panel/pages/quick-panel/quota/QuotaSection.tsx"), "utf8");
    expect(page).toContain("useSyncExternalStore");
    expect(page).toContain("runtime.start()");
    expect(page).toContain("runtime.stop()");
    expect(page).toContain("runtime.clear()");
    expect(page).toContain("runtime.refresh(true)");
    expect(page).toContain("QUICK_PANEL_REFRESH_EVENT");
    expect(page).toContain('onOpenMain("quota")');
    const shellPage = readFileSync(join(REPO, "src/panel/pages/quick-panel/QuickPanelPage.tsx"), "utf8");
    expect(shellPage).toContain("QuotaSection");
    expect(shellPage).toContain('activeTab === "quota"');
    expect(shellPage).toContain("visible={panelVisible}");
    expect(shellPage).toContain("QUICK_PANEL_REFRESH_EVENT");
    const runtimeSource = readFileSync(join(REPO, "src/panel/pages/quick-panel/quota/runtime.ts"), "utf8");
    expect(runtimeSource).not.toContain("/api/usage/stats");
    expect(runtimeSource).not.toContain("tray-summary");
    expect(runtimeSource).not.toContain("/api/agent-usage");
    const rust = readFileSync(join(REPO, "desktop-tauri/src-tauri/src/shell/quick_panel.rs"), "utf8");
    expect(rust).toContain("orlaya:quick-panel-hidden");
    expect(rust).toContain("HIDDEN_EVAL");
    const main = readFileSync(join(REPO, "desktop-tauri/src-tauri/src/main.rs"), "utf8");
    const start = main.indexOf("fn add_quick_panel_capability");
    const block = main.slice(start, main.indexOf("\n}\n", start));
    expect(block).toContain('"allow-local-agent-quota-snapshot"');
    expect(block).not.toContain("allow-local-agent-checkin");
    expect(block).not.toContain("allow-shell-get-settings");
  });
});
