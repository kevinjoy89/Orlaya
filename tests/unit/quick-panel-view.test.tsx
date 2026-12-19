import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  QuickPanelView,
  type QuickPanelStatus,
} from "@/panel/pages/quick-panel/QuickPanelView";

function render(overrides: Partial<React.ComponentProps<typeof QuickPanelView>> = {}) {
  return renderToStaticMarkup(
    <QuickPanelView
      locale="en"
      status="ready"
      activeTab="overview"
      onTabChange={() => {}}
      onRefresh={() => {}}
      onOpenMain={() => {}}
      {...overrides}
    />,
  );
}

function selectedTabs(html: string) {
  return [...html.matchAll(/role="tab"[^>]*aria-selected="(true|false)"/g)]
    .filter((m) => m[1] === "true")
    .length;
}

describe("QuickPanelView foundation", () => {
  it("renders the Laceflower brand, status and the main-window entry", () => {
    const html = render();
    expect(html).toContain("Orlaya");
    expect(html).toContain('viewBox="0 0 64 64"');
    expect(html).toContain('data-status="ready"');
    expect(html).toContain("Running");
    expect(html).toContain('aria-label="Open Orlaya"');
    expect(html).toContain("Open Orlaya");
  });

  it("renders the four tabs with exactly one selected", () => {
    const html = render({ activeTab: "usage" });
    for (const label of ["Overview", "Quota", "Usage", "Routing"]) {
      expect(html).toContain(`>${label}</button>`);
    }
    expect((html.match(/role="tab"/g) || []).length).toBe(4);
    expect(selectedTabs(html)).toBe(1);
    expect(html).toMatch(/id="qp-tab-usage"[^>]*aria-selected="true"/);
    expect(html).toMatch(/id="qp-tab-overview"[^>]*aria-selected="false"/);
    expect(html).toContain('data-active-tab="usage"');
  });

  it("keeps the main content static and exposes focused live status regions", () => {
    const html = render({ refreshError: true, refreshing: true, status: "locked" });
    expect(html.indexOf('class="qp-header"')).toBeGreaterThanOrEqual(0);
    expect(html.indexOf('class="qp-main"')).toBeGreaterThan(html.indexOf('class="qp-header"'));
    expect(html.indexOf('class="qp-footer"')).toBeGreaterThan(html.indexOf('class="qp-main"'));
    expect(html).toMatch(/class="qp-main"[^>]*role="tabpanel"/);
    expect(html).not.toMatch(/class="qp-main"[^>]*aria-live=/);
    for (const testId of ["qp-live-status", "qp-live-error", "qp-live-session", "qp-live-updated"]) {
      expect(html).toContain(`data-testid="${testId}"`);
    }
    expect((html.match(/role="status" aria-live="polite"/g) || []).length).toBeGreaterThanOrEqual(4);
  });

  it("uses a roving tab index for the selected tab", () => {
    const html = render({ activeTab: "usage" });
    expect(html).toMatch(/id="qp-tab-usage"[^>]*aria-selected="true"[^>]*tabindex="0"/);
    expect(html).toMatch(/id="qp-tab-overview"[^>]*aria-selected="false"[^>]*tabindex="-1"/);
  });

  it("shows the offline fallback with an entry back to the main window", () => {
    const html = render({ status: "offline" });
    expect(html).toContain('data-status="offline"');
    expect(html).toContain("Gateway offline");
    expect(html).toContain("Open Orlaya");
    expect(html).not.toContain('class="qp-page"');
  });

  it("shows the signed-out state and a login entry for an expired session", () => {
    const html = render({ status: "locked" });
    expect(html).toContain('data-status="locked"');
    expect(html).toContain("Session expired");
    expect(html).toContain("Sign in from the main window");
    expect(html).not.toContain("No data yet");
  });

  it("renders a shared empty state for pages that have no content yet", () => {
    const html = render({ activeTab: "quota" });
    expect(html).toContain('class="qp-page"');
    expect(html).toContain("No data yet");
    expect(html).toContain("New records will appear here");
  });

  it("renders every tab in all three locales", () => {
    const expected = {
      en: ["Overview", "Quota", "Usage", "Routing", "Running", "Refresh"],
      "zh-CN": ["概览", "额度", "用量", "路由", "运行中", "刷新"],
      "zh-TW": ["概覽", "額度", "用量", "路由", "執行中", "重新整理"],
    } as const;
    for (const [locale, words] of Object.entries(expected)) {
      const html = render({ locale: locale as any });
      for (const word of words) expect(html, `${locale}: ${word}`).toContain(word);
    }
  });

  it("exposes the active gateway port without any credential", () => {
    const html = render({ port: 20129 });
    expect(html).toContain("Listening on 127.0.0.1:20129");
    expect(html).not.toMatch(/OrlayaGuard|token/i);
  });

  it("renders injected page content once real data views are attached", () => {
    const html = render({
      activeTab: "routing",
      children: <div data-testid="routing-content">routing detail</div>,
    });
    expect(html).toContain('data-testid="routing-content"');
    expect(html).not.toContain("No data yet");
  });

  it("sends the footer entry to the main-window page matching the active tab", () => {
    expect(render({ activeTab: "overview" })).toContain('data-open-target="dashboard"');
    expect(render({ activeTab: "quota" })).toContain('data-open-target="quota"');
    expect(render({ activeTab: "usage" })).toContain('data-open-target="usage"');
    expect(render({ activeTab: "routing" })).toContain('data-open-target="routing"');
  });

  it("orders the header actions as refresh, main window, then settings", () => {
    const html = render({ locale: "zh-TW" });
    const refresh = html.indexOf('aria-label="重新整理"');
    const main = html.indexOf('aria-label="開啟 Orlaya"');
    const settings = html.indexOf('aria-label="開啟主視窗設定"');
    expect(refresh).toBeGreaterThanOrEqual(0);
    expect(main).toBeGreaterThan(refresh);
    expect(settings).toBeGreaterThan(main);
  });

  it("keeps footer freshness and main-window entry without a duplicate refresh action", () => {
    const html = render({ locale: "en", refreshError: true });
    expect(html).toContain('data-testid="qp-updated"');
    expect(html).toContain('data-testid="qp-refresh-failed"');
    expect(html).toContain('data-open-target="dashboard"');
    expect(html).not.toContain('data-testid="qp-footer-refresh"');
  });
});

describe("quick panel status labels", () => {
  const cases: Array<[QuickPanelStatus, string]> = [
    ["loading", "Connecting…"],
    ["ready", "Running"],
    ["offline", "Offline"],
    ["locked", "Locked"],
  ];
  it.each(cases)("labels %s", (status, label) => {
    expect(render({ status })).toContain(label);
  });

  it("associates only the active tab with the rendered panel", () => {
    const html = render({ activeTab: "usage" });
    expect(html).toContain('id="qp-tab-usage" aria-selected="true" aria-controls="qp-panel-usage"');
    expect(html).not.toMatch(/id="qp-tab-(overview|quota|routing)"[^>]*aria-controls=/);
    expect(html).toContain('id="qp-panel-usage"');
  });
});
