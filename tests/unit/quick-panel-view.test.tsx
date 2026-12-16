import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  QuickPanelView,
  type QuickPanelStatus,
  type QuickPanelTab,
} from "@/panel/pages/quick-panel/QuickPanelView";

function render(overrides: Partial<React.ComponentProps<typeof QuickPanelView>> = {}) {
  return renderToStaticMarkup(
    <QuickPanelView
      locale="en"
      status="ready"
      activeTab="overview"
      onTabChange={() => {}}
      onHide={() => {}}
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

  it("uses a scrollable middle region between fixed header and footer", () => {
    const html = render();
    expect(html.indexOf('class="qp-header"')).toBeGreaterThanOrEqual(0);
    expect(html.indexOf('class="qp-main"')).toBeGreaterThan(html.indexOf('class="qp-header"'));
    expect(html.indexOf('class="qp-footer"')).toBeGreaterThan(html.indexOf('class="qp-main"'));
    expect(html).toContain('aria-live="polite"');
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

  it("reflects the pinned state and renders the pin control", () => {
    const plain = render();
    expect(plain).toContain('data-pinned="false"');
    expect(plain).toContain('class="qp-header"');
    expect(plain).toContain('data-testid="qp-pin"');
    expect(plain).toContain('aria-label="Pin panel"');
    const pinned = render({ pinned: true, onTogglePin: () => {} });
    expect(pinned).toContain('data-pinned="true"');
    expect(pinned).toContain('class="qp-header qp-header-pinned"');
    expect(pinned).toContain('aria-label="Unpin panel"');
    expect(pinned).toContain('aria-pressed="true"');
  });

  it("labels the header actions in the active locale", () => {
    const html = render({ locale: "zh-TW" });
    expect(html).toContain('aria-label="重新整理"');
    expect(html).toContain('aria-label="開啟主視窗設定"');
    expect(html).toContain('aria-label="開啟 Orlaya"');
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

  it("renders every tab id", () => {
    const tabs: QuickPanelTab[] = ["overview", "quota", "usage", "routing"];
    for (const tab of tabs) {
      const html = render({ activeTab: tab });
      expect(html).toContain(`id="qp-tab-${tab}"`);
      expect(html).toContain(`aria-controls="qp-panel-${tab}"`);
    }
  });
});
