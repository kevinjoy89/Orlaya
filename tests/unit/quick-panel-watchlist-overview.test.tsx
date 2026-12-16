import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { OverviewPage } from "@/panel/pages/quick-panel/OverviewPage";
import { parseTraySummary } from "@/panel/pages/quick-panel/overview";
import type { UsageOverviewState } from "@/panel/pages/quick-panel/overviewStore";

const summary = parseTraySummary({
  day: { requests: 2, prompt: 100, completion: 50, cached: 20, errors: 0 },
})!;

function state(): UsageOverviewState {
  return {
    source: "gateway",
    period: "day",
    status: "ready",
    summary,
    summarySource: "gateway",
    error: false,
  };
}

function render(slots: Parameters<typeof OverviewPage>[0]["slots"]) {
  return renderToStaticMarkup(
    <OverviewPage
      locale="en"
      state={state()}
      onSelectSource={() => {}}
      onSelectPeriod={() => {}}
      slots={slots}
    />,
  );
}

describe("overview reminder slot placement", () => {
  it("places the reminder slot below the trend and above the ranking", () => {
    const html = render({
      trend: <span data-testid="trend-slot">trend</span>,
      reminders: <span data-testid="reminders-slot">reminders</span>,
      ranking: <span data-testid="ranking-slot">ranking</span>,
    });
    const trendAt = html.indexOf('data-slot="trend"');
    const remindersAt = html.indexOf('data-slot="reminders"');
    const rankingAt = html.indexOf('data-slot="ranking"');
    expect(trendAt).toBeGreaterThan(-1);
    expect(remindersAt).toBeGreaterThan(trendAt);
    expect(rankingAt).toBeGreaterThan(remindersAt);
  });

  it("omits the reminder slot when nothing needs attention", () => {
    const html = render({});
    expect(html).not.toContain('data-slot="reminders"');
  });
});
