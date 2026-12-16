import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  QuotaReminders,
  type QuotaRemindersProps,
} from "@/panel/pages/quick-panel/watchlist/QuotaReminders";
import { buildOverviewReminders, type ReminderInput } from "@/panel/pages/quick-panel/watchlist/reminders";
import { WATCHLIST_STRINGS, watchlistText } from "@/panel/pages/quick-panel/watchlist/watchlistStrings";

function item(
  id: string,
  options: Partial<ReminderInput> & { percent?: number | null } = {},
): ReminderInput {
  const percent = options.percent === undefined ? 50 : options.percent;
  return {
    id,
    enabled: true,
    quotaCapable: true,
    source: "provider",
    worstPercent: percent,
    level: percent === null ? "unknown" : "normal",
    providerLabel: options.providerLabel || id,
    accountLabel: options.accountLabel === undefined ? null : options.accountLabel,
    ...options,
  };
}

function render(overrides: Partial<QuotaRemindersProps> = {}) {
  const items = overrides.items || [];
  const stars = overrides.stars || [];
  const reminders = buildOverviewReminders(items, stars);
  return renderToStaticMarkup(
    <QuotaReminders
      locale="en"
      items={items}
      stars={stars}
      reminders={reminders}
      onOpenQuota={() => {}}
      {...overrides}
    />,
  );
}

describe("overview quota reminder block", () => {
  it("lists at most three projects that need attention and links to the quota page", () => {
    const items = [
      item("a", { percent: 0, level: "depleted", providerLabel: "Claude" }),
      item("b", { percent: 4, level: "tight", providerLabel: "Codex" }),
      item("c", { percent: 20, level: "attention", providerLabel: "Gemini" }),
      item("d", { percent: 25, level: "attention", providerLabel: "Cursor" }),
    ];
    const html = render({ items });
    expect(html).toContain('data-testid="qp-quota-reminders"');
    expect(html).toContain('data-reminder-mode="reminders"');
    expect(html).toContain("Needs attention");
    expect((html.match(/data-quota-reminder=/g) || []).length).toBe(3);
    expect(html).toContain("Claude");
    expect(html).toContain("Codex");
    expect(html).toContain("Gemini");
    expect(html).not.toContain("Cursor");
    expect(html).toContain('data-testid="qp-quota-reminders-open"');
    expect(html).toContain("Open Quota");
  });

  it("shows the lowest remaining quota across the watch scope", () => {
    const items = [item("a", { percent: 40 }), item("b", { percent: 6, level: "tight" })];
    const html = render({ items });
    expect(html).toContain("Lowest remaining");
    expect(html).toContain("6%");
  });

  it("compresses a healthy scope into a single line", () => {
    const items = [item("a", { percent: 80 }), item("b", { percent: 90 })];
    const html = render({ items });
    expect(html).toContain('data-reminder-mode="healthy"');
    expect(html).toContain("Quota healthy across 2 watched projects");
    expect(html).not.toContain('data-quota-reminder="');
    expect((html.match(/<li/g) || []).length).toBe(0);
  });

  it("renders nothing when the watch scope has no comparable data", () => {
    const items = [item("a", { percent: null, level: "unknown" })];
    const html = render({ items });
    expect(html).not.toContain('data-testid="qp-quota-reminders"');
    expect(html).toBe("");
  });

  it("hides unknown percentages rather than showing them as zero", () => {
    const items = [
      item("a", { percent: null, level: "unknown", providerLabel: "UnknownOnly" }),
      item("b", { percent: 3, level: "tight", providerLabel: "Tight" }),
    ];
    const html = render({ items });
    expect(html).toContain("Tight");
    expect(html).not.toContain("UnknownOnly");
    expect(html).not.toContain("0%");
  });

  it("follows the starred scope and says which scope is active", () => {
    const items = [
      item("starred", { percent: 60, level: "normal", providerLabel: "Starred" }),
      item("other", { percent: 0, level: "depleted", providerLabel: "Other" }),
    ];
    const html = render({ items, stars: ["starred"] });
    expect(html).toContain('data-reminder-mode="healthy"');
    expect(html).toContain("Quota healthy across 1 watched projects");
    expect(html).not.toContain("Other");
  });

  it("localizes the reminder copy in all three locales", () => {
    const items = [item("a", { percent: 2, level: "tight" })];
    const zh = render({ items, locale: "zh-CN" });
    expect(zh).toContain("需要关注");
    expect(zh).toContain("最低剩余额度");
    expect(zh).toContain("前往额度");
    const tw = render({ items, locale: "zh-TW" });
    expect(tw).toContain("需要關注");
    expect(tw).toContain("最低剩餘額度");
    for (const [key, entry] of Object.entries(WATCHLIST_STRINGS)) {
      for (const locale of ["en", "zh-CN", "zh-TW"] as const) {
        expect((entry as Record<string, string>)[locale], `${key}.${locale}`).toBeTruthy();
      }
    }
    expect(watchlistText("fr" as any, "remindersTitle")).toBe("Needs attention");
    expect(watchlistText("en", "healthyLine", { count: 3 })).toBe(
      "Quota healthy across 3 watched projects",
    );
  });

  it("renders reminder percentages with the shared quota formatter", () => {
    const items = [item("a", { percent: 9.55, level: "tight" })];
    const html = render({ items });
    expect(html).toContain("9.55%");
  });
});
