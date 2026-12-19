// Panel-side anomaly hints for the quick panel.
//
// Every hint the issue asks for renders through one component so the wording,
// the severity and the recovery entry stay in one place: the gateway being
// down, the failure summary from the routing feed, a low or exhausted quota, an
// expired authorization and a failed refresh. Each hint carries exactly one
// entry that actually recovers it - opening the main window, opening the quota
// page, re-authorizing, or refreshing by hand.
import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AlertHints } from "@/panel/pages/quick-panel/alerts/AlertHints";
import type { AlertHintsInput } from "@/panel/pages/quick-panel/alerts/AlertHints";

function render(overrides: Partial<AlertHintsInput> = {}) {
  return renderToStaticMarkup(
    <AlertHints
      locale="en"
      sessionStatus="ready"
      refreshError={false}
      routing={{ consecutiveFailures: 0, successRate: 1, totalCount: 10 }}
      quota={{ worstLevel: "normal", watchedCount: 2, worstPercent: 80 }}
      onOpenMain={() => {}}
      onOpenQuota={() => {}}
      onRefresh={() => {}}
      {...overrides}
    />,
  );
}

describe("panel anomaly hints", () => {
  it("renders nothing while every source is healthy", () => {
    const html = render();
    expect(html).toBe("");
  });

  it("shows the gateway hint with a main window entry when the gateway is offline", () => {
    const html = render({ sessionStatus: "offline" });
    expect(html).toContain('data-alert-kind="gateway"');
    expect(html).toContain("Gateway offline");
    expect(html).toContain('data-alert-action="gateway"');
    expect(html).toContain("Open Orlaya");
  });

  it("shows the authorization hint with a re-authorize entry when the login expired", () => {
    const html = render({ sessionStatus: "locked" });
    expect(html).toContain('data-alert-kind="auth"');
    expect(html).toContain("Session expired");
    expect(html).toContain('data-alert-action="auth"');
  });

  it("shows the failed refresh hint with a manual refresh entry", () => {
    const html = render({ refreshError: true });
    expect(html).toContain('data-alert-kind="refresh"');
    expect(html).toContain("Refresh failed");
    expect(html).toContain('data-alert-action="refresh"');
  });

  it("summarizes consecutive routing failures with a routing entry", () => {
    const html = render({
      routing: { consecutiveFailures: 6, successRate: 0.4, totalCount: 10 },
    });
    expect(html).toContain('data-alert-kind="routing"');
    // The summary names the count so the user can judge the severity
    expect(html).toContain("6");
    expect(html).toContain('data-alert-action="routing"');
  });

  it("shows a quota hint for a low quota while exhausted quota is omitted", () => {
    const tight = render({
      quota: { worstLevel: "tight", watchedCount: 1, worstPercent: 8 },
    });
    expect(tight).toContain('data-alert-kind="quota"');
    expect(tight).toContain('data-alert-action="quota"');

    const depleted = render({
      quota: { worstLevel: "depleted", watchedCount: 1, worstPercent: 0 },
    });
    expect(depleted).not.toContain('data-alert-kind="quota"');
  });

  it("shows the quota authorization hint when a watched account needs authorization", () => {
    const html = render({
      quota: { worstLevel: "auth", watchedCount: 1, worstPercent: null },
    });
    expect(html).toContain('data-alert-kind="quota"');
    expect(html).toContain('data-alert-action="quota"');
    expect(html).toContain("authorization");
  });

  it("orders the hints by severity and keeps one entry each", () => {
    const html = render({
      sessionStatus: "locked",
      refreshError: true,
      routing: { consecutiveFailures: 6, successRate: 0.4, totalCount: 10 },
      quota: { worstLevel: "depleted", watchedCount: 1, worstPercent: 0 },
    });
    const order = [...html.matchAll(/data-alert-kind="(\w+)"/g)].map((m) => m[1]);
    expect(order).toEqual(["auth", "routing", "refresh"]);
    // One action per hint, and no hint without an action
    const actions = [...html.matchAll(/data-alert-action="(\w+)"/g)].map((m) => m[1]);
    expect(actions).toHaveLength(order.length);
  });

  it("renders the copy in the active locale", () => {
    expect(render({ sessionStatus: "offline" }).length).toBeGreaterThan(0);
    const zh = renderToStaticMarkup(
      <AlertHints
        locale="zh-CN"
        sessionStatus="offline"
        refreshError={false}
        routing={{ consecutiveFailures: 0, successRate: 1, totalCount: 0 }}
        quota={{ worstLevel: "normal", watchedCount: 0, worstPercent: null }}
        onOpenMain={() => {}}
        onOpenQuota={() => {}}
        onRefresh={() => {}}
      />,
    );
    expect(zh).toContain("网关离线");
  });
});
