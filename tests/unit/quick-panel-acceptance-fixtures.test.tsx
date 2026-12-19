import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { OverviewPage } from "@/panel/pages/quick-panel/OverviewPage";
import { QuickPanelView } from "@/panel/pages/quick-panel/QuickPanelView";
import { QuotaReminders } from "@/panel/pages/quick-panel/watchlist/QuotaReminders";
import { RoutingTraceDetail } from "@/panel/pages/quick-panel/RoutingTraceDetail";
import {
  createQuickPanelFixtures,
  QUICK_PANEL_FIXTURES,
  type QuickPanelFixtureName,
} from "../fixtures/quick-panel-scenarios";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (relative: string) => readFileSync(join(REPO, relative), "utf8");

function renderFixture(name: QuickPanelFixtureName): string {
  const fixture = QUICK_PANEL_FIXTURES[name];
  if (fixture.kind === "panel") {
    return renderToStaticMarkup(
      <QuickPanelView locale="en" status={fixture.status} activeTab="overview" onOpenMain={() => {}} />,
    );
  }
  if (fixture.kind === "overview") {
    return renderToStaticMarkup(
      <OverviewPage
        locale="en"
        state={fixture.state}
        onSelectSource={() => {}}
        onSelectPeriod={() => {}}
        onRetry={() => {}}
        onOpenUsage={() => {}}
        slots={fixture.slots}
      />,
    );
  }
  if (fixture.kind === "quota") {
    return renderToStaticMarkup(
      <QuotaReminders
        locale="en"
        items={fixture.items}
        stars={[]}
        onOpenQuota={() => {}}
      />,
    );
  }
  return renderToStaticMarkup(<RoutingTraceDetail locale="en" trace={fixture.trace} />);
}

describe("quick panel acceptance fixtures", () => {
  it("derives all fixture timestamps from one injectable runtime anchor", () => {
    const anchor = Date.parse("2030-04-05T06:07:08.000Z");
    const fixtures = createQuickPanelFixtures(anchor);
    const overview = fixtures.noData;
    const routing = fixtures.routingFallback;

    expect(overview.kind).toBe("overview");
    if (overview.kind !== "overview" || routing.kind !== "routing") return;
    expect(overview.state.updatedAt).toBe(anchor);
    expect(Date.parse(routing.trace.startedAt)).toBe(anchor);
    expect(Date.parse(routing.trace.finishedAt)).toBe(anchor + 3470);
  });

  it.each([
    ["quotaDepleted", 'data-reminder-level="depleted"'],
    ["noData", 'data-testid="qp-overview-empty"'],
    ["refreshFailed", 'data-testid="qp-overview-refresh-failed"'],
    ["gatewayOffline", 'data-testid="qp-offline"'],
    ["sessionExpired", 'data-testid="qp-locked"'],
    ["routingFallback", 'data-testid="routing-trace" data-final-status="success"'],
  ] as const)("renders the stable %s state", (name, marker) => {
    expect(renderFixture(name)).toContain(marker);
  });

  it("keeps fixture controls outside the formal quick panel", () => {
    const source = [
      read("src/panel/pages/quick-panel/QuickPanelPage.tsx"),
      read("src/panel/pages/quick-panel/QuickPanelView.tsx"),
      read("src/panel/quick-panel.tsx"),
    ].join("\n");
    expect(source).not.toMatch(/scene|scenario|演示场景|模拟托盘|theme toggle/i);
  });

  it("keeps fallback attempts ordered and sanitized", () => {
    const html = renderFixture("routingFallback");
    expect(html.indexOf("gpt-5.5")).toBeLessThan(html.indexOf("claude-opus"));
    expect(html).toContain("a***@example.org");
    expect(html).not.toContain("TOP_SECRET");
  });
});
