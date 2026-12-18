import { describe, expect, it, vi } from "vitest";
import React, { isValidElement, type ReactElement, type ReactNode } from "react";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import {
  QuotaReminders,
  QuotaRemindersView,
  REMINDER_TICK_MS,
  scheduleReminderTick,
  type QuotaRemindersProps,
} from "@/panel/pages/quick-panel/watchlist/QuotaReminders";
import { buildOverviewReminders, type ReminderInput } from "@/panel/pages/quick-panel/watchlist/reminders";
import { WATCH_SNAPSHOT_KEY, readWatchSnapshot } from "@/panel/pages/quick-panel/watchlist/snapshot";
import { WATCHLIST_STRINGS, watchlistText } from "@/panel/pages/quick-panel/watchlist/watchlistStrings";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

const NOW = Date.parse("2026-12-17T03:28:00.000Z");
const RESET = "2026-12-17T05:00:00.000Z";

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
    windowName: null,
    windowResetAt: null,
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
      now={NOW}
      onOpenQuota={() => {}}
      {...overrides}
    />,
  );
}

function rowOf(html: string, id: string): string {
  const match = new RegExp(`<li[^>]*data-quota-reminder="${id}"[^>]*>(.*?)</li>`).exec(html);
  return match?.[1] ?? "";
}

function findAll(
  node: ReactNode,
  predicate: (element: ReactElement<Record<string, any>>) => boolean,
): Array<ReactElement<Record<string, any>>> {
  const out: Array<ReactElement<Record<string, any>>> = [];
  const visit = (value: any) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const entry of value) visit(entry);
      return;
    }
    if (isValidElement(value)) {
      const element = value as ReactElement<Record<string, any>>;
      if (predicate(element)) out.push(element);
      visit(element.props.children);
    }
  };
  visit(node);
  return out;
}

describe("overview quota reminder block", () => {
  it("lists at most three projects that need attention", () => {
    const items = [
      item("a", { percent: 0, level: "depleted", providerLabel: "Claude", windowName: "5h", windowResetAt: RESET }),
      item("b", { percent: 4, level: "tight", providerLabel: "Codex", windowName: "Weekly", windowResetAt: RESET }),
      item("c", { percent: 20, level: "attention", providerLabel: "Gemini", windowName: "Daily", windowResetAt: RESET }),
      item("d", { percent: 25, level: "attention", providerLabel: "Cursor", windowName: "Monthly", windowResetAt: RESET }),
    ];
    const html = render({ items });
    expect(html).toContain('data-testid="qp-quota-reminders"');
    expect(html).toContain('data-reminder-mode="reminders"');
    expect((html.match(/data-quota-reminder=/g) || []).length).toBe(3);
    expect(html).toContain("Claude · 5h");
    expect(html).toContain("Codex · Weekly");
    expect(html).toContain("Gemini · Daily");
    expect(html).not.toContain("Cursor");
  });

  it("renders the remaining-reminder header with the view-all entry on the right", () => {
    const items = [
      item("a", { percent: 4, level: "tight", providerLabel: "Claude", windowName: "5h", windowResetAt: RESET }),
    ];
    const html = render({ items });
    expect(html).toMatch(/<h3>Quota reminders · remaining<\/h3>/);
    expect(html).toContain("View all ›");
    expect(html).toContain('data-testid="qp-quota-reminders-open"');
    const headAt = html.indexOf('class="qp-quota-reminders-head"');
    const headingAt = html.indexOf("<h3>");
    const openAt = html.indexOf('data-testid="qp-quota-reminders-open"');
    const listAt = html.indexOf('class="qp-quota-reminders-list"');
    expect(headAt).toBeGreaterThan(-1);
    expect(headingAt).toBeGreaterThan(headAt);
    expect(openAt).toBeGreaterThan(headingAt);
    expect(openAt).toBeLessThan(listAt);
    expect(html).not.toContain("Open Quota");
    expect(html).not.toContain("Lowest remaining");
    expect(html).not.toContain("qp-quota-reminders-lowest");
  });

  it("opens the quota page from the view-all button in both modes", () => {
    const items = [
      item("a", { percent: 4, level: "tight", providerLabel: "Claude", windowName: "5h", windowResetAt: RESET }),
    ];
    const onOpenQuota = vi.fn();
    const tree = QuotaRemindersView({
      locale: "en",
      items,
      stars: [],
      reminders: buildOverviewReminders(items, []),
      now: NOW,
      onOpenQuota,
    });
    const button = findAll(tree, (element) => element.props["data-testid"] === "qp-quota-reminders-open")[0];
    expect(button).toBeTruthy();
    expect(button.props.type).toBe("button");
    button.props.onClick();
    expect(onOpenQuota).toHaveBeenCalledTimes(1);
  });

  it("renders four columns per row: provider and window, bar, percent and countdown", () => {
    const items = [
      item("a", { percent: 4, level: "tight", providerLabel: "Claude", windowName: "5h", windowResetAt: RESET }),
    ];
    const html = render({ items });
    const row = rowOf(html, "a");
    const tokens = [
      "Claude · 5h",
      'class="qp-quota-reminder-track"',
      'class="qp-quota-reminder-fill" style="width:4%"',
      'class="qp-quota-reminder-percent">4%</span>',
      'class="qp-quota-reminder-reset">1h 32m</span>',
    ];
    const positions = tokens.map((token) => row.indexOf(token));
    expect(positions.every((position) => position > -1)).toBe(true);
    expect(positions).toEqual([...positions].sort((a, b) => a - b));
    expect(html).toContain('data-reminder-level="tight"');
    expect(html).toContain("qp-quota-reminder-tight");
  });

  it("does not render the account label in reminder rows", () => {
    const items = [
      item("a", {
        percent: 4,
        level: "tight",
        providerLabel: "Claude",
        accountLabel: "work@example.org",
        windowName: "5h",
        windowResetAt: RESET,
      }),
    ];
    const html = render({ items });
    expect(html).toContain("Claude · 5h");
    expect(html).not.toContain("work@example.org");
    expect(html).not.toContain("qp-quota-reminder-account");
  });

  it("compresses a healthy scope into a titled header and one summary line", () => {
    const items = [
      item("a", { percent: 80, level: "normal", providerLabel: "Claude" }),
      item("b", { percent: 90, level: "normal", providerLabel: "Codex" }),
    ];
    const html = render({ items });
    expect(html).toContain('data-reminder-mode="healthy"');
    expect(html).toMatch(/<h3>Quota healthy<\/h3>/);
    expect(html).toContain("View all ›");
    expect(html).toContain('data-testid="qp-quota-reminders-open"');
    expect(html).toContain("Quota healthy across 2 watched projects");
    expect(html).toContain("Lowest remaining");
    expect(html).toContain("80%");
    expect(html).toContain("qp-quota-reminders-healthy-dot");
    expect(html).not.toContain('data-quota-reminder="');
    expect(html).not.toContain("<li");
    expect(html).not.toContain("Quota reminders · remaining");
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
      item("b", { percent: 3, level: "tight", providerLabel: "Tight", windowName: "5h", windowResetAt: RESET }),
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

  it("keeps legacy snapshots on the name and percentage without inventing zero", () => {
    const map = new Map<string, string>();
    const storage = {
      getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
      setItem: (key: string, value: string) => {
        map.set(key, value);
      },
      removeItem: (key: string) => {
        map.delete(key);
      },
    };
    storage.setItem(WATCH_SNAPSHOT_KEY, JSON.stringify([
      {
        id: "legacy",
        enabled: true,
        quotaCapable: true,
        source: "provider",
        worstPercent: 12,
        level: "attention",
        providerLabel: "Claude",
        accountLabel: null,
      },
    ]));
    const items = readWatchSnapshot(storage);
    const html = render({ items });
    const row = rowOf(html, "legacy");
    expect(row).toContain("Claude");
    expect(row).not.toContain("Claude ·");
    expect(row).toContain('class="qp-quota-reminder-percent">12%</span>');
    expect(row).toContain('class="qp-quota-reminder-fill" style="width:12%"');
    expect(row).toContain('class="qp-quota-reminder-reset">—</span>');
    expect(html).not.toContain("0%");
  });

  it("computes the countdown from the injected clock and shows a dash once it passes", () => {
    const items = [
      item("a", { percent: 4, level: "tight", providerLabel: "Claude", windowName: "5h", windowResetAt: RESET }),
    ];
    expect(render({ items, now: Date.parse("2026-12-17T03:28:00.000Z") })).toContain("1h 32m");
    expect(render({ items, now: Date.parse("2026-12-17T04:00:00.000Z") })).toContain("1h 0m");
    expect(render({ items, now: Date.parse("2026-12-17T06:00:00.000Z") })).toContain(
      'class="qp-quota-reminder-reset">—</span>',
    );
  });

  it("falls back to the current clock when no now is injected", () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(NOW);
      const items = [
        item("a", { percent: 4, level: "tight", providerLabel: "Claude", windowName: "5h", windowResetAt: RESET }),
      ];
      const html = renderToStaticMarkup(
        <QuotaReminders
          locale="en"
          items={items}
          stars={[]}
          reminders={buildOverviewReminders(items, [])}
          onOpenQuota={() => {}}
        />,
      );
      expect(html).toContain("1h 32m");
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows needs-authorization for auth rows and a dash for unknown countdowns", () => {
    const items = [
      item("tight", { percent: 4, level: "tight", providerLabel: "Claude", windowName: "5h", windowResetAt: null }),
      item("auth", { percent: null, level: "auth", providerLabel: "Qoder", windowName: "Weekly", windowResetAt: RESET }),
    ];
    const html = render({ items });
    expect(rowOf(html, "auth")).toContain(
      'class="qp-quota-reminder-reset">Needs authorization</span>',
    );
    expect(rowOf(html, "tight")).toContain('class="qp-quota-reminder-reset">—</span>');
    expect(html).not.toContain("1h 32m");
  });

  it("recomputes the countdown every minute while mounted and stops on cleanup", () => {
    vi.useFakeTimers();
    try {
      const onTick = vi.fn();
      const stop = scheduleReminderTick(onTick);
      vi.advanceTimersByTime(REMINDER_TICK_MS - 1);
      expect(onTick).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onTick).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(REMINDER_TICK_MS);
      expect(onTick).toHaveBeenCalledTimes(2);
      stop();
      vi.advanceTimersByTime(REMINDER_TICK_MS * 3);
      expect(onTick).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("wires the minute ticker into the mounted block when no clock is injected", () => {
    const source = read("src/panel/pages/quick-panel/watchlist/QuotaReminders.tsx");
    expect(source).toMatch(/useEffect\(\(\) => \{[\s\S]*?return scheduleReminderTick\(/);
    expect(source).toContain("}, [fixedNow]);");
  });

  it("localizes the reminder copy in all three locales", () => {
    const tight = [
      item("a", { percent: 2, level: "tight", providerLabel: "P", windowName: "W", windowResetAt: RESET }),
      item("b", { percent: null, level: "auth", providerLabel: "Qoder", windowName: "Weekly", windowResetAt: RESET }),
    ];
    const zh = render({ items: tight, locale: "zh-CN" });
    expect(zh).toMatch(/<h3>额度提醒 · 剩余<\/h3>/);
    expect(zh).toContain("查看全部 ›");
    expect(zh).toContain("P · W");
    expect(zh).toContain("需授权");
    expect(zh).not.toContain("需要关注");
    expect(zh).not.toContain("前往额度");
    expect(zh).not.toContain("最低剩余额度");
    const tw = render({ items: tight, locale: "zh-TW" });
    expect(tw).toMatch(/<h3>額度提醒 · 剩餘<\/h3>/);
    expect(tw).toContain("查看全部 ›");
    expect(tw).toContain("需授權");
    expect(tw).not.toContain("需要關注");
    expect(tw).not.toContain("前往額度");
    expect(tw).not.toContain("最低剩餘額度");
    const en = render({ items: tight, locale: "en" });
    expect(en).toContain("Quota reminders · remaining");
    expect(en).toContain("View all ›");
    expect(en).toContain("Needs authorization");

    const healthy = [item("ok", { percent: 80, level: "normal" })];
    const healthyZh = render({ items: healthy, locale: "zh-CN" });
    expect(healthyZh).toMatch(/<h3>额度正常<\/h3>/);
    expect(healthyZh).toContain("1 个关注项目额度正常");
    expect(healthyZh).toContain("最低剩余额度");
    expect(healthyZh).toContain("查看全部 ›");
    const healthyTw = render({ items: healthy, locale: "zh-TW" });
    expect(healthyTw).toMatch(/<h3>額度正常<\/h3>/);
    expect(healthyTw).toContain("1 個關注項目額度正常");
    expect(healthyTw).toContain("最低剩餘額度");
    const healthyEn = render({ items: healthy, locale: "en" });
    expect(healthyEn).toMatch(/<h3>Quota healthy<\/h3>/);
    expect(healthyEn).toContain("Quota healthy across 1 watched projects");
    expect(healthyEn).toContain("Lowest remaining");

    for (const [key, entry] of Object.entries(WATCHLIST_STRINGS)) {
      for (const locale of ["en", "zh-CN", "zh-TW"] as const) {
        expect((entry as Record<string, string>)[locale], `${key}.${locale}`).toBeTruthy();
      }
    }
    expect(watchlistText("fr" as any, "remindersTitle")).toBe("Quota reminders · remaining");
    expect(watchlistText("en", "healthyLine", { count: 3 })).toBe(
      "Quota healthy across 3 watched projects",
    );
  });

  it("renders reminder percentages with the shared quota formatter", () => {
    const items = [
      item("a", { percent: 9.55, level: "tight", providerLabel: "Claude", windowName: "5h", windowResetAt: RESET }),
    ];
    const html = render({ items });
    expect(html).toContain("9.55%");
    expect(html).toContain('style="width:9.55%"');
  });

  it("styles the reminder block as a flat divider section with a 14px/620 heading", () => {
    const css = read("src/panel/pages/quick-panel/quick-panel.css");
    const section = /\.qp-quota-reminders\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(section).toMatch(/border-top:\s*1px solid var\(--qp-border\)/);
    expect(section).toMatch(/padding-top:\s*10px/);
    expect(section).not.toMatch(/background\s*:/);
    expect(section).not.toMatch(/border-radius/);
    const heading = /\.qp-quota-reminders-head h3\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(heading).toMatch(/font-size:\s*14px/);
    expect(heading).toMatch(/font-weight:\s*620/);
  });

  it("lays out four columns with a 6px bar whose fill follows the row level color", () => {
    const css = read("src/panel/pages/quick-panel/quick-panel.css");
    const row = /\.qp-quota-reminder\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(row).toMatch(/grid-template-columns:\s*40%\s+1fr\s+14%\s+20%/);
    const track = /\.qp-quota-reminder-track\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(track).toMatch(/height:\s*6px/);
    expect(track).toMatch(/border-radius:\s*5px/);
    const fill = /\.qp-quota-reminder-fill\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(fill).toMatch(/background:\s*currentColor/);
    expect(css).toMatch(
      /\.qp-quota-reminder-depleted,\s*\.qp-quota-reminder-tight,\s*\.qp-quota-reminder-auth\s*\{[^}]*color:\s*var\(--qp-danger\)/,
    );
    expect(css).toMatch(/\.qp-quota-reminder-attention\s*\{[^}]*color:\s*var\(--qp-warn\)/);
    expect(css).toMatch(/\.qp-quota-reminder\s*\{[^}]*color:\s*var\(--qp-ink\)/);
  });
});
