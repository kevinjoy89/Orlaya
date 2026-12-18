import { describe, it, expect, vi } from "vitest";
import React, { isValidElement, type ReactElement, type ReactNode } from "react";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import { OverviewPage, type OverviewPageProps } from "@/panel/pages/quick-panel/OverviewPage";
import { CompactNumber } from "@/panel/pages/quick-panel/CompactNumber";
import { SelectMenuView } from "@/panel/pages/quick-panel/SelectMenu";
import { CostHints, CostSection } from "@/panel/pages/quick-panel/cost/CostSection";
import type { UsageCostState } from "@/panel/pages/quick-panel/cost/costStore";
import { parseTraySummary } from "@/panel/pages/quick-panel/overview";
import type { UsageOverviewState } from "@/panel/pages/quick-panel/overviewStore";
import { parseUsageSnapshot } from "@/panel/pages/quick-panel/usage/usageModel";
import { OverviewTrend } from "@/panel/pages/quick-panel/usage/OverviewTrend";
import { formatExact } from "@/panel/pages/quick-panel/format";
import type { UsageCostTotals } from "@/shared/utils/usageMoney";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

const summary = parseTraySummary({
  day: { requests: 2, prompt: 100, completion: 50, cached: 20, errors: 0 },
  week: { requests: 5, prompt: 200, completion: 100, cached: 100, errors: 3 },
  month: { requests: 9, prompt: 900, completion: 100, cached: 100, errors: 1 },
  year: { requests: 12, prompt: 1200, completion: 300, cached: 300, errors: 0 },
  all: { requests: 20, prompt: 2000, completion: 500, cached: 500, errors: 4 },
})!;

function state(overrides: Partial<UsageOverviewState> = {}): UsageOverviewState {
  return {
    source: "gateway",
    period: "day",
    status: "ready",
    summary,
    summarySource: "gateway",
    error: false,
    ...overrides,
  };
}

function props(overrides: Partial<OverviewPageProps> = {}): OverviewPageProps {
  return {
    locale: "en",
    state: state(),
    onSelectSource: () => {},
    onSelectPeriod: () => {},
    onRetry: () => {},
    onOpenUsage: () => {},
    ...overrides,
  };
}

function render(overrides: Partial<OverviewPageProps> = {}) {
  return renderToStaticMarkup(<OverviewPage {...props(overrides)} />);
}

function costState(overrides: Partial<UsageCostTotals> = {}): UsageCostState {
  return {
    source: "gateway",
    period: "day",
    status: "ready",
    summary: {
      currency: "USD",
      total: {
        requests: 0,
        reference: [],
        channel: [],
        legacy: [],
        savings: null,
        discount: null,
        comparableRequests: 0,
        legacyRequests: 0,
        ...overrides,
      },
      byModel: [],
      byProvider: [],
      buckets: [],
    },
    error: false,
  };
}

function overviewCost(overrides: Partial<UsageCostTotals> = {}) {
  return <CostSection locale="en" variant="overview" state={costState(overrides)} />;
}

function usageSnapshot(overrides: Record<string, unknown> = {}) {
  return parseUsageSnapshot({
    source: "gateway",
    period: "day",
    currency: "USD",
    bucketKind: "hour",
    totals: {
      tokens: 300,
      input: 200,
      output: 100,
      cached: 40,
      requests: 3,
      cost: { amount: 1.5, currency: "USD" },
    },
    buckets: [
      { key: "2026-12-17 00:00", tokens: 0, input: 0, output: 0, cached: 0, requests: 0, cost: null },
      {
        key: "2026-12-17 08:00",
        tokens: 100,
        input: 60,
        output: 40,
        cached: 10,
        requests: 1,
        cost: { amount: 0.5, currency: "USD" },
      },
      { key: "2026-12-17 09:00", tokens: 200, input: 140, output: 60, cached: 30, requests: 2, cost: null },
    ],
    rankings: { model: [], provider: [], tool: [] },
    dimensions: ["model"],
    ...overrides,
  })!;
}

/** Consecutive day buckets with a non-zero token trend */
function dailyBuckets(count: number, start: string) {
  const base = Date.parse(`${start}T00:00:00Z`);
  return Array.from({ length: count }, (_, index) => ({
    key: new Date(base + index * 86_400_000).toISOString().slice(0, 10),
    tokens: index === 0 ? 1000 : (index % 7) * 5,
    input: 0,
    output: 0,
    cached: 0,
    requests: index === 0 ? 1 : 0,
    cost: null,
  }));
}

/** Axis labels of the compact trend, in render order */
function axisLabels(html: string): string[] {
  const block = /<div class="qp-trend-axis"[^>]*>(.*?)<\/div>/.exec(html)?.[1] ?? "";
  return Array.from(block.matchAll(/<span>([^<]+)<\/span>/g), (match) => match[1]);
}

/** Opening tag of the bar for one bucket */
function barTag(html: string, key: string): string {
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const tag = new RegExp(`<i[^>]*data-bucket="${escaped}"[^>]*>`).exec(html)?.[0];
  expect(tag, key).toBeDefined();
  return tag!;
}

/** Exact markup of one balanced div, starting at its opening tag */
function balancedDiv(html: string, startIndex: number): string {
  const tags = /<div\b|<\/div>/g;
  tags.lastIndex = startIndex;
  let depth = 0;
  let match: RegExpExecArray | null;
  while ((match = tags.exec(html)) !== null) {
    depth += match[0] === "</div>" ? -1 : 1;
    if (depth === 0) return html.slice(startIndex, tags.lastIndex);
  }
  throw new Error("unbalanced markup starting at the hero row");
}

/** Markup of the headline row itself, without the neighbouring blocks */
function heroRow(html: string): string {
  const start = html.indexOf('<div class="qp-hero-row"');
  expect(start).toBeGreaterThan(-1);
  return balancedDiv(html, start);
}

function findAll(
  node: ReactNode,
  predicate: (element: ReactElement<Record<string, any>>) => boolean,
): Array<ReactElement<Record<string, any>>> {
  const out: Array<ReactElement<Record<string, any>>> = [];
  const visit = (value: any) => {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item);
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

describe("overview page gateway rendering", () => {
  it("shows total tokens as input plus output with requests, zero failures and cache hit", () => {
    const html = render();
    expect(html).toContain('data-testid="qp-overview"');
    expect(html).toContain('data-source="gateway"');
    expect(html).toContain('data-period="day"');
    expect(html).toContain(">150</div>");
    expect(html).toContain("Total Tokens");
    expect(html).toContain("2</b> requests");
    expect(html).toContain("0 failed");
    expect(html).toContain("20.0%");
    expect(html).toContain("Cache hit");
    expect(html).toMatch(/qp-failure-zero/);
    expect(html).not.toContain("qp-failure-alert");
    expect(html).not.toMatch(/records/);
  });

  it("uses the selected period bucket and highlights real failures", () => {
    const html = render({ state: state({ period: "week" }) });
    expect(html).toContain('data-period="week"');
    expect(html).toContain(">300</div>");
    expect(html).toContain("5</b> requests");
    expect(html).toContain("3 failed");
    expect(html).toContain("50.0%");
    expect(html).toContain("qp-failure-alert");
    expect(html).not.toContain("qp-failure-zero");
    expect(html).toMatch(/aria-pressed="true"[^>]*data-period="week"|data-period="week"[^>]*aria-pressed="true"/);
  });

  it("marks every period button with aria-pressed and selects exactly one", () => {
    const html = render({ state: state({ period: "month" }) });
    for (const label of ["Today", "This week", "This month", "This year", "All time"]) {
      expect(html).toContain(label);
    }
    expect((html.match(/aria-pressed="true"/g) || []).length).toBe(1);
    expect(html).toMatch(/aria-pressed="true"[^>]*data-period="month"|data-period="month"[^>]*aria-pressed="true"/);
  });

  it("labels local sessions as records and never renders a failure metric", () => {
    const html = render({
      state: state({ source: "local", summarySource: "local", period: "week" }),
    });
    expect(html).toContain('data-source="local"');
    expect(html).toContain("5</b> records");
    expect(html).toContain("50.0%");
    expect(html).not.toContain("requests");
    expect(html).not.toContain("failed");
    expect(html).not.toContain('data-testid="qp-overview-failures"');
    expect(html).toContain('<span class="qp-sr-only">Data source: </span>');
    expect(html).toContain('<span class="qp-pick-value">Local sessions</span>');
    expect(html).not.toContain('aria-label="Data source:');
  });

  it("never shows another source's summary before the new source has loaded", () => {
    const html = render({
      state: state({ source: "local", summarySource: "gateway", status: "loading", summary }),
    });
    expect(html).toContain('data-testid="qp-overview-loading"');
    expect(html).toContain("Loading usage…");
    expect(html).not.toContain('data-testid="qp-overview-tokens"');
    expect(html).toContain('data-source="local"');
  });

  it("renders a refresh failure note while keeping the last successful summary", () => {
    const html = render({ state: state({ error: true }) });
    expect(html).toContain('data-testid="qp-overview-refresh-failed"');
    expect(html).toContain("Refresh failed");
    expect(html).toContain(">150</div>");
  });

  it("renders the empty state with filters and a jump to usage analytics", () => {
    const empty = parseTraySummary({ day: { requests: 0, prompt: 0, completion: 0, cached: 0 } })!;
    const html = render({ state: state({ summary: empty }) });
    expect(html).toContain('data-testid="qp-overview-empty"');
    expect(html).toContain("No usage yet");
    expect(html).toContain("Open Usage Analytics");
    expect(html).toContain("Today");
    expect(html).not.toContain('data-testid="qp-overview-tokens"');
  });

  it("renders a retry action when loading failed and keeps the filters visible", () => {
    const html = render({ state: state({ status: "error", summary: null, summarySource: null, error: true }) });
    expect(html).toContain('data-testid="qp-overview-error"');
    expect(html).toContain("Couldn&#x27;t load usage");
    expect(html).toContain("Retry");
    expect(html).toContain("Today");
    expect(html).not.toContain('data-testid="qp-overview-tokens"');
  });

  it("renders in Simplified Chinese and Traditional Chinese", () => {
    const simplified = render({ locale: "zh-CN", state: state({ period: "week" }) });
    for (const word of ["总 Token", "本周", "次请求", "次失败", "缓存命中", "数据源"]) {
      expect(simplified, word).toContain(word);
    }
    const traditional = render({
      locale: "zh-TW",
      state: state({ source: "local", summarySource: "local", period: "week" }),
    });
    for (const word of ["總 Token", "本週", "筆記錄", "快取命中", "本地工作階段".replace("本地", "本機"), "資料來源"]) {
      expect(traditional, word).toContain(word);
    }
  });

  it("reserves empty slots for cost, trend and ranking sections", () => {
    const base = render();
    expect(base).not.toContain('data-slot="cost"');
    expect(base).not.toContain('data-slot="trend"');
    expect(base).not.toContain('data-slot="ranking"');
    const slotted = render({
      slots: {
        cost: <span data-testid="cost-slot">cost</span>,
        trend: <span data-testid="trend-slot">trend</span>,
        ranking: <span data-testid="ranking-slot">ranking</span>,
      },
    });
    expect(slotted).toContain('data-slot="cost"');
    expect(slotted).toContain('data-testid="cost-slot"');
    expect(slotted).toContain('data-slot="trend"');
    expect(slotted).toContain('data-slot="ranking"');
  });

  it("leaves the usage analytics entry to the ranking slot when one is supplied", () => {
    // The ranking component carries its own analytics link, so rendering the page
    // level one as well would put two identical entries on the same screen
    const slotted = render({
      slots: { ranking: <span data-testid="ranking-slot">ranking</span> },
    });
    expect(slotted).not.toContain('data-testid="qp-open-usage"');

    // Without a ranking slot the page has to keep offering the entry
    expect(render()).toContain('data-testid="qp-open-usage"');
  });
});

describe("overview hero row", () => {
  it("shares one row between the token total and the reference cost", () => {
    const html = render({
      slots: {
        cost: overviewCost({
          requests: 4,
          reference: [{ amount: 15, currency: "USD" }],
          channel: [{ amount: 7, currency: "USD" }],
          discount: 0.4666,
          comparableRequests: 2,
        }),
      },
    });
    const hero = heroRow(html);

    expect(hero).toContain('data-testid="qp-overview-tokens"');
    expect(hero).toContain("Total Tokens");
    expect(hero).toContain('data-slot="cost"');
    expect(hero).toContain('data-testid="qp-cost-reference"');
    expect(hero).toContain("$15.00");
    expect(hero).toContain("Reference Cost");
    // The token total stays on the left and the cost moves to its right
    expect(hero.indexOf('data-testid="qp-cost-reference"')).toBeGreaterThan(
      hero.indexOf('data-testid="qp-overview-tokens"'),
    );
  });

  it("keeps a cost placeholder instead of zero when the reference price is unknown", () => {
    const html = render({
      slots: { cost: overviewCost({ requests: 3, legacyRequests: 3 }) },
    });
    const hero = heroRow(html);

    expect(hero).toContain("No reference price");
    expect(hero).not.toContain("$0.00");
  });

  it("drops the input, output and cached breakdown from the overview", () => {
    const html = render({ slots: { cost: overviewCost({ requests: 4 }) } });

    expect(html).not.toContain('data-testid="qp-overview-breakdown"');
    expect(html).not.toContain("qp-breakdown");
    // Scope the copy check to the headline row: the page reuses these words in
    // unrelated labels, so a whole-page absence check would assert too much
    const hero = heroRow(html);
    for (const label of ["Input", "Output", "Cached"]) {
      expect(hero, label).not.toContain(label);
    }
  });

  it("keeps the exchange-rate dates and old-pricing hint below the hero row", () => {
    const base = costState({
      requests: 2,
      reference: [{ amount: 12, currency: "USD" }],
      channel: [],
      legacyRequests: 1,
    });
    const withRates: UsageCostState = {
      ...base,
      summary: {
        ...base.summary!,
        rateDates: ["2026-12-01", "2026-12-02", "2026-12-17"],
      },
    };
    const html = render({
      slots: {
        cost: <CostSection locale="en" variant="overview" state={withRates} />,
        costHints: <CostHints locale="en" state={withRates} />,
      },
    });
    const hero = heroRow(html);

    // The headline row holds only the two figures; the caveat list lives below
    expect(hero).not.toContain("Exchange rate date");
    expect(hero).not.toContain("2026-12-01");
    expect(hero).not.toContain("Recorded before reference pricing");
    expect(html).toContain('data-slot="cost-hints"');
    expect(html).toContain("Exchange rate date");
    expect(html).toContain("2026-12-17");
    expect(html).toContain("Recorded before reference pricing");
    expect(html.indexOf('data-slot="cost-hints"')).toBeGreaterThan(
      html.indexOf('class="qp-hero-row"'),
    );
  });
});

describe("overview hero compact number", () => {
  const largeSummary = parseTraySummary({
    day: { requests: 3, prompt: 9_000_000, completion: 90_000, cached: 0, errors: 0 },
  })!;

  it("renders the suffix as its own element beside the digits", () => {
    const html = render({ state: state({ summary: largeSummary }) });
    const match =
      /<div class="qp-hero"[^>]*data-testid="qp-overview-tokens"[^>]*title="9,090,000"[^>]*>([\s\S]*?)<\/div>/.exec(
        html,
      );
    expect(match).not.toBeNull();
    expect(match![1]).toBe('9.09<span class="qp-hero-unit">M</span>');
  });

  it("keeps the exact-value title and renders totals below 1000 without a suffix element", () => {
    const html = render();
    const hero = /<div class="qp-hero"[^>]*data-testid="qp-overview-tokens"[^>]*>([\s\S]*?)<\/div>/.exec(
      html,
    );
    expect(hero).not.toBeNull();
    expect(hero![0]).toContain('title="150"');
    expect(hero![1]).toBe("150");
    expect(heroRow(html)).not.toContain("qp-hero-unit");
  });

  it("renders unit-less text such as an em dash without an empty suffix element", () => {
    expect(renderToStaticMarkup(<CompactNumber value="—" />)).toBe("—");
    expect(renderToStaticMarkup(<CompactNumber value={999} />)).toBe("999");
    expect(renderToStaticMarkup(<CompactNumber value={9_090_000} />)).toBe(
      '9.09<span class="qp-hero-unit">M</span>',
    );
  });

  it("styles the digits at 40px and the suffix at 22px with reset tracking", () => {
    const css = read("src/panel/pages/quick-panel/quick-panel.css");
    const hero = /\.qp-hero\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    const unit = /\.qp-hero-unit\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(hero).toMatch(/font-size:\s*40px/);
    expect(hero).toMatch(/letter-spacing:\s*-1\.6px/);
    expect(unit).toMatch(/font-size:\s*22px/);
    expect(unit).toMatch(/letter-spacing:\s*0\s*;/);
  });
});

describe("overview trend", () => {
  it("renders one bar per usage bucket with the token height ratio", () => {
    const html = renderToStaticMarkup(<OverviewTrend locale="en" snapshot={usageSnapshot()} />);
    expect(html).toContain('data-testid="qp-overview-trend"');
    expect((html.match(/data-bucket=/g) || []).length).toBe(3);
    expect(html).toContain('data-bucket="2026-12-17 00:00"');
    // An empty bucket stays at zero height instead of drawing a zero-token bar
    expect(html).toMatch(/data-bucket="2026-12-17 00:00"[^>]*data-empty="true"/);
    expect(html).toMatch(/data-bucket="2026-12-17 00:00"[^>]*style="height:0%"/);
    // The largest bucket fills the available height
    expect(html).toMatch(/data-bucket="2026-12-17 09:00"[^>]*style="height:100%"/);
  });

  it("marks the current local hour bucket and no other bar on the day grid", () => {
    const dayBuckets = Array.from({ length: 24 }, (_, hour) => ({
      key: `2026-12-17 ${String(hour).padStart(2, "0")}:00`,
      tokens: hour === 9 ? 500 : 100,
      input: 0,
      output: 0,
      cached: 0,
      requests: 1,
      cost: null,
    }));
    const html = renderToStaticMarkup(
      <OverviewTrend
        locale="en"
        snapshot={usageSnapshot({ buckets: dayBuckets })}
        now={new Date(2026, 11, 17, 9, 30).getTime()}
      />,
    );
    expect(barTag(html, "2026-12-17 09:00")).toContain("qp-bar-current");
    expect((html.match(/qp-bar-current/g) || []).length).toBe(1);
    expect(barTag(html, "2026-12-17 08:00")).not.toContain("qp-bar-current");
  });

  it("marks today's bucket on day grids and highlights nothing when no bucket matches", () => {
    const weekBuckets = Array.from({ length: 7 }, (_, index) => ({
      key: `2026-12-${String(14 + index).padStart(2, "0")}`,
      tokens: 100 + index,
      input: 0,
      output: 0,
      cached: 0,
      requests: 1,
      cost: null,
    }));
    const week = usageSnapshot({ period: "week", bucketKind: "day", buckets: weekBuckets });

    const today = renderToStaticMarkup(
      <OverviewTrend locale="en" snapshot={week} now={new Date(2026, 11, 17, 23, 45).getTime()} />,
    );
    expect(barTag(today, "2026-12-17")).toContain("qp-bar-current");
    expect((today.match(/qp-bar-current/g) || []).length).toBe(1);

    const outsideRange = renderToStaticMarkup(
      <OverviewTrend locale="en" snapshot={week} now={new Date(2026, 11, 24, 0, 5).getTime()} />,
    );
    expect(outsideRange).not.toContain("qp-bar-current");

    const outsideYear = renderToStaticMarkup(
      <OverviewTrend locale="en" snapshot={week} now={new Date(2027, 0, 1, 0, 5).getTime()} />,
    );
    expect(outsideYear).not.toContain("qp-bar-current");
  });

  it("labels every bar accessibly and shows the exact value in a styled tip instead of a native title", () => {
    const buckets = [
      { key: "2026-12-17 00:00", tokens: 0, input: 0, output: 0, cached: 0, requests: 0, cost: null },
      { key: "2026-12-17 08:00", tokens: 1234567, input: 0, output: 0, cached: 0, requests: 1, cost: null },
      { key: "2026-12-17 09:00", tokens: 2000, input: 0, output: 0, cached: 0, requests: 1, cost: null },
    ];
    const html = renderToStaticMarkup(
      <OverviewTrend
        locale="en"
        snapshot={usageSnapshot({ buckets })}
        now={new Date(2026, 11, 17, 8, 30).getTime()}
      />,
    );

    expect(html).not.toContain(" title=");
    expect(html).not.toContain("qp-bar-label");
    for (const [key, tip] of [
      ["2026-12-17 00:00", "00:00 · 0"],
      ["2026-12-17 08:00", "08:00 · 1,234,567"],
      ["2026-12-17 09:00", "09:00 · 2,000"],
    ]) {
      const tag = barTag(html, key);
      expect(tag).toContain(`data-tip="${tip}"`);
      expect(tag).toContain(`aria-label="${tip}"`);
    }
  });

  it("changes the bucket grid and axis labels with the selected period", () => {
    const dayBuckets = Array.from({ length: 24 }, (_, hour) => ({
      key: `2026-12-17 ${String(hour).padStart(2, "0")}:00`,
      tokens: hour >= 20 ? 0 : hour * 10,
      input: 0,
      output: 0,
      cached: 0,
      requests: hour >= 20 ? 0 : 1,
      cost: null,
    }));
    const day = renderToStaticMarkup(
      <OverviewTrend locale="en" snapshot={usageSnapshot({ buckets: dayBuckets })} />,
    );
    expect(day).toContain('data-buckets="24"');
    expect((day.match(/data-bucket=/g) || []).length).toBe(24);
    expect(axisLabels(day)).toEqual(["00:00", "12:00", "23:00"]);
    // Future hour buckets keep a zero height instead of a baseline bar
    expect(day).toMatch(/data-bucket="2026-12-17 23:00"[^>]*data-empty="true"/);

    const weekBuckets = Array.from({ length: 7 }, (_, index) => ({
      key: `2026-12-${String(14 + index).padStart(2, "0")}`,
      tokens: (index + 1) * 100,
      input: 0,
      output: 0,
      cached: 0,
      requests: 1,
      cost: null,
    }));
    const week = renderToStaticMarkup(
      <OverviewTrend
        locale="en"
        snapshot={usageSnapshot({ period: "week", bucketKind: "day", buckets: weekBuckets })}
      />,
    );
    expect(week).toContain('data-buckets="7"');
    expect((week.match(/data-bucket=/g) || []).length).toBe(7);
    expect(axisLabels(week)).toEqual(["12-14", "12-17", "12-20"]);
  });

  it("renders nothing before the snapshot has buckets so the slot never takes space", () => {
    expect(renderToStaticMarkup(<OverviewTrend locale="en" snapshot={null} />)).toBe("");
    expect(
      renderToStaticMarkup(<OverviewTrend locale="en" snapshot={usageSnapshot({ buckets: [] })} />),
    ).toBe("");
  });

  it("renders nothing when every bucket of a full grid carries no token", () => {
    // The server zero-fills every bucket of the period, so a full bucket list
    // cannot distinguish an empty period from a populated one; the total does.
    const zero = usageSnapshot({
      totals: { tokens: 0, input: 0, output: 0, cached: 0, requests: 0, cost: null },
      buckets: Array.from({ length: 24 }, (_, hour) => ({
        key: `2026-12-17 ${String(hour).padStart(2, "0")}:00`,
        tokens: 0,
        input: 0,
        output: 0,
        cached: 0,
        requests: 0,
        cost: null,
      })),
    });
    expect(renderToStaticMarkup(<OverviewTrend locale="en" snapshot={zero} />)).toBe("");
  });

  it("keeps one bar per bucket for month and year grids and removes the gaps of a dense year", () => {
    const month = renderToStaticMarkup(
      <OverviewTrend
        locale="en"
        snapshot={usageSnapshot({
          period: "month",
          bucketKind: "day",
          buckets: dailyBuckets(31, "2026-03-01"),
        })}
      />,
    );
    expect(month).toContain('data-buckets="31"');
    expect((month.match(/data-bucket=/g) || []).length).toBe(31);
    expect(month).not.toContain("qp-trend-dense");

    const year = renderToStaticMarkup(
      <OverviewTrend
        locale="en"
        snapshot={usageSnapshot({
          period: "year",
          bucketKind: "day",
          buckets: dailyBuckets(365, "2026-01-01"),
        })}
      />,
    );
    expect(year).toContain('data-buckets="365"');
    expect((year.match(/data-bucket=/g) || []).length).toBe(365);
    // A year grid would need more gap pixels than the panel is wide, so the
    // compact strip drops the gaps and clips nothing.
    expect(year).toContain("qp-trend-dense");

    const css = read("src/panel/pages/quick-panel/usage/usage.css");
    expect(css).toMatch(/\.qp-trend-compact\s*\{[^}]*overflow:\s*hidden/);
    expect(css).toMatch(/\.qp-trend-compact\s+\.qp-bar\s*\{[^}]*min-width:\s*0/);
    expect(css).toMatch(/\.qp-trend-compact\s+\.qp-bar-empty\s*\{[^}]*min-height:\s*0/);
    expect(css).toMatch(/\.qp-trend-compact\.qp-trend-dense\s*\{[^}]*gap:\s*0/);
  });

  it("sits between the info row and the quota reminders", () => {
    const html = render({
      slots: {
        cost: <span>cost</span>,
        trend: <span data-testid="trend-slot">trend</span>,
        reminders: <span data-testid="reminders-slot">reminder</span>,
        ranking: <span data-testid="ranking-slot">ranking</span>,
      },
    });
    const info = html.indexOf('data-testid="qp-overview-info"');
    const trend = html.indexOf('data-testid="trend-slot"');
    const reminders = html.indexOf('data-testid="reminders-slot"');
    expect(info).toBeGreaterThan(-1);
    expect(trend).toBeGreaterThan(info);
    expect(reminders).toBeGreaterThan(trend);
  });
});

describe("overview page callbacks", () => {
  it("selects periods and opens usage analytics from both the data and empty states", () => {
    const onSelectPeriod = vi.fn();
    const onOpenUsage = vi.fn();
    const tree = OverviewPage(props({ onSelectPeriod, onOpenUsage })) as ReactElement;
    const week = findAll(tree, (el) => el.props["data-period"] === "week" && typeof el.props.onClick === "function")[0];
    week.props.onClick();
    expect(onSelectPeriod).toHaveBeenCalledWith("week");
    findAll(tree, (el) => el.props["data-testid"] === "qp-open-usage")[0].props.onClick();
    findAll(tree, (el) => el.props["data-testid"] === "qp-open-usage")[0].props.onClick();
    expect(onOpenUsage).toHaveBeenCalled();

    const empty = parseTraySummary({ day: { requests: 0, prompt: 0, completion: 0, cached: 0 } })!;
    const emptyTree = OverviewPage(
      props({ state: state({ summary: empty }), onOpenUsage }),
    ) as ReactElement;
    const emptyUsage = findAll(emptyTree, (el) => el.props["data-testid"] === "qp-overview-empty-usage")[0];
    emptyUsage.props.onClick();
    expect(onOpenUsage).toHaveBeenCalledTimes(3);
  });

  it("invokes retry from the error state", () => {
    const onRetry = vi.fn();
    const tree = OverviewPage(
      props({ state: state({ status: "error", summary: null, summarySource: null, error: true }), onRetry }),
    ) as ReactElement;
    const retry = findAll(tree, (el) => el.type === "button" && el.props.children === "Retry")[0];
    retry.props.onClick();
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("themed select menu markup", () => {
  const options = [
    { value: "gateway", label: "Orlaya" },
    { value: "local", label: "Local sessions" },
  ];

  it("shows a closed trigger with menu semantics", () => {
    const html = renderToStaticMarkup(
      <SelectMenuView
        label="Data source"
        value="gateway"
        options={options}
        open={false}
        highlightedIndex={0}
        triggerId="source-trigger"
        menuId="source-menu"
      />,
    );
    expect(html).toContain('aria-haspopup="menu"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('<span class="qp-sr-only">Data source: </span>');
    expect(html).toContain('<span class="qp-pick-value">Orlaya</span>');
    expect(html).not.toContain('aria-label="Data source:');
    expect(html).not.toContain('role="menu"');
    expect(html).not.toContain("qp-menu-check");
  });

  it("marks the current item with accent state and a check mark while open", () => {
    const html = renderToStaticMarkup(
      <SelectMenuView
        label="Data source"
        value="local"
        options={options}
        open
        highlightedIndex={1}
        triggerId="source-trigger"
        menuId="source-menu"
      />,
    );
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-controls="source-menu"');
    expect(html).toContain('id="source-menu"');
    expect(html).toContain('role="menu"');
    expect(html).toContain('aria-label="Data source"');
    expect((html.match(/role="menuitemradio"/g) || []).length).toBe(2);
    expect(html).toMatch(
      /<button[^>]*role="menuitemradio"[^>]*aria-checked="true"[^>]*data-value="local"[^>]*>.*?Local sessions.*?qp-menu-check.*?✓/,
    );
    expect(html).toMatch(
      /<button[^>]*role="menuitemradio"[^>]*aria-checked="false"[^>]*data-value="gateway"/,
    );
    expect(html).toContain("qp-menu-item-checked");
    expect(html).toContain("qp-menu-item-active");
    expect((html.match(/qp-menu-check/g) || []).length).toBe(1);
    expect(html).toContain("✓");
  });
});

describe("overview wiring guards", () => {
  it("routes Escape through the escape layer before collapsing the panel", () => {
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    const consume = page.indexOf("quickPanelEscapeLayer.consume()");
    const collapse = page.indexOf("collapse();");
    expect(consume).toBeGreaterThan(-1);
    expect(collapse).toBeGreaterThan(consume);
    expect(page).toContain("enabled: state.status === \"ready\"");
    expect(page).toContain("shownEvent: QUICK_PANEL_SHOWN_EVENT");
    expect(page).toContain("openMain(\"usage\")");
    expect(page).toContain("<OverviewPage");

    const menu = read("src/panel/pages/quick-panel/SelectMenu.tsx");
    expect(menu).toContain("quickPanelEscapeLayer.push");
    expect(menu).toContain("quickPanelEscapeLayer.push(() => closeMenu(true))");
    expect(menu).toContain("selectMenuKeyDown(");
    expect(menu).toContain("selectMenuTriggerKeyDown(");
    expect(menu).toContain("event.stopPropagation()");
  });

  it("reloads tray defaults whenever the reused panel is shown and clears data when the session is lost", () => {
    const hook = read("src/panel/pages/quick-panel/useUsageOverview.ts");
    const session = read("src/panel/pages/quick-panel/useQuickPanelSession.ts");
    expect(session).toContain("window.addEventListener(shownEvent, onShown)");
    expect(hook).toContain("enabled && visible");
    expect(hook).toContain("store.clear()");
    expect(hook).toContain("store.activate()");
    expect(hook).toContain("quickPanelBridge.trayDefaults()");
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    expect(page).toContain("void overview.refresh()");
  });

  it("styles the checked dropdown item with the accent background and weakens zero failures", () => {
    const css = read("src/panel/pages/quick-panel/quick-panel.css");
    expect(css).toMatch(/\.qp-menu-item\[aria-checked="true"\],[^{]*\{[^}]*background:\s*var\(--qp-soft\)/);
    expect(css).toContain(".qp-menu-check");
    expect(css).toMatch(/\.qp-failure-zero\s*\{[^}]*color:\s*var\(--qp-muted\)/);
    expect(css).toMatch(/\.qp-failure-alert\s*\{[^}]*color:\s*var\(--qp-danger\)/);
    expect(css).toContain("--qp-warn: #b45309");
    expect(css).toContain("--qp-warn: #fbbf24");
  });

  it("right-aligns the hero cost column next to the token total", () => {
    const css = read("src/panel/pages/quick-panel/quick-panel.css");
    expect(css).toMatch(/\.qp-hero-cost\s*\{[^}]*align-items:\s*flex-end/);
    expect(css).toMatch(/\.qp-hero-cost\s*\{[^}]*text-align:\s*right/);

    const costCss = read("src/panel/pages/quick-panel/cost/cost.css");
    expect(costCss).toMatch(/\.qp-cost-overview\s*\{[^}]*align-items:\s*flex-end/);
  });

  it("fills the trend slot from the usage snapshot the overview already requests", () => {
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    expect(page).toContain("OverviewTrend");
    const slotsStart = page.indexOf("slots={{");
    const usagePage = page.indexOf("<UsagePage");
    expect(slotsStart).toBeGreaterThan(-1);
    expect(usagePage).toBeGreaterThan(slotsStart);
    const slots = page.slice(slotsStart, usagePage);
    expect(slots).toMatch(/\btrend\b/);
    // The slot reuses the per-source/period snapshot instead of a second request
    expect(page).toContain("const trendSnapshot = topModelsState.snapshot;");
    expect(slots).toContain("snapshot={trendSnapshot}");
    // The availability decision lives in the trend component, not in the page
    expect(slots).not.toContain("buckets.length");
  });

  it("draws the overview trend on a 79px three-line grid with no bottom border", () => {
    const css = read("src/panel/pages/quick-panel/usage/usage.css");
    const compact = /\.qp-trend-compact\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(compact).toMatch(/height:\s*79px/);
    expect(compact).toMatch(/border-bottom:\s*(0|none)/);
    expect(compact).toContain("repeating-linear-gradient");
    expect(compact).toMatch(/transparent\s+0\s+25px/);
    expect(compact).toMatch(/var\(--qp-border\)\s+25px\s+26px/);
    expect(css).toContain(".qp-trend-axis");
  });

  it("paints compact bars teal with accent current and hover states and a styled hover tip", () => {
    const css = read("src/panel/pages/quick-panel/usage/usage.css");
    const bar = /\.qp-trend-compact \.qp-bar\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(bar).toMatch(/background:\s*#86c7bb/);
    expect(css).toMatch(
      /\.qp-trend-compact \.qp-bar-current,\s*\.qp-trend-compact \.qp-bar:hover\s*\{[^}]*background:\s*var\(--qp-ink\)/,
    );

    const tip = /\.qp-trend-compact \.qp-bar:hover::after\s*\{([^}]*)\}/.exec(css)?.[1] ?? "";
    expect(tip).toMatch(/content:\s*attr\(data-tip\)/);
    expect(tip).toMatch(/position:\s*absolute/);
    expect(tip).toMatch(/top:\s*0/);
    expect(tip).toMatch(/right:\s*0/);
    expect(tip).toMatch(/background:\s*var\(--qp-text\)/);
    expect(tip).toMatch(/color:\s*var\(--qp-surface\)/);
  });

  it("renders both trend grids through one bar strip and one exact formatter", () => {
    const bars = read("src/panel/pages/quick-panel/usage/TrendBars.tsx");
    const overview = read("src/panel/pages/quick-panel/usage/OverviewTrend.tsx");
    const usage = read("src/panel/pages/quick-panel/usage/UsageView.tsx");
    const formatter = read("src/panel/pages/quick-panel/format.ts");

    expect(bars).toContain("export function TrendBars");
    expect(bars).toContain("qp-bar-empty");
    expect(bars).toContain("qp-bar-current");
    for (const source of [overview, usage]) {
      expect(source).toContain("<TrendBars");
      expect(source).not.toContain('"qp-bar qp-bar-empty"');
    }

    expect(formatter).toContain("export function formatExact");
    for (const rel of [
      "src/panel/pages/quick-panel/OverviewPage.tsx",
      "src/panel/pages/quick-panel/usage/OverviewTrend.tsx",
      "src/panel/pages/quick-panel/usage/UsageView.tsx",
      "src/panel/pages/quick-panel/usage/TrendBars.tsx",
    ]) {
      expect(read(rel), rel).not.toMatch(/function formatExact/);
    }
    expect(formatExact(1234567)).toBe("1,234,567");
  });
});
