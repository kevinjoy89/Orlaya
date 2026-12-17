import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuickPanelView } from "@/panel/pages/quick-panel/QuickPanelView";
import {
  formatQuickPanelUpdatedAt,
  quickPanelFreshness,
} from "@/panel/pages/quick-panel/freshness";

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

const at = (iso: string) => new Date(iso).getTime();

describe("quick panel freshness helpers", () => {
  it("describes how long ago the data was refreshed", () => {
    const now = at("2026-12-17T10:00:00Z");
    expect(quickPanelFreshness(now, now)).toBe("justNow");
    expect(quickPanelFreshness(now - 5000, now)).toBe("justNow");
    expect(quickPanelFreshness(now - 45000, now)).toBe("secondsAgo");
    expect(quickPanelFreshness(now - 5 * 60000, now)).toBe("minutesAgo");
    expect(quickPanelFreshness(now - 3 * 3600000, now)).toBe("hoursAgo");
    expect(quickPanelFreshness(null, now)).toBe("never");
  });

  it("never claims a future timestamp is in the future", () => {
    const now = at("2026-12-17T10:00:00Z");
    expect(quickPanelFreshness(now + 60000, now)).toBe("justNow");
  });

  it("formats the wall clock time for the active locale", () => {
    const stamp = at("2026-12-17T10:04:05Z");
    // The locale decides between a 12 hour and a 24 hour clock; both keep the
    // hours, minutes and seconds separators the footer relies on
    expect(formatQuickPanelUpdatedAt(stamp, "en")).toMatch(/^\d{1,2}:\d{2}:\d{2}(\s?[AP]M)?$/);
    expect(formatQuickPanelUpdatedAt(stamp, "zh-CN")).toMatch(/^\d{1,2}:\d{2}:\d{2}(\s?[AP]M)?$/);
    expect(formatQuickPanelUpdatedAt(null, "en")).toBe("");
  });
});

describe("quick panel footer freshness", () => {
  it("shows the last successful update time in the footer", () => {
    const html = render({ updatedAt: at("2026-12-17T10:04:05Z"), now: at("2026-12-17T10:04:30Z") });
    expect(html).toContain('data-testid="qp-updated"');
    expect(html).toMatch(/Updated/);
    expect(html).not.toContain("Listening on");
  });

  it("keeps the timestamp visible when the last refresh failed", () => {
    const html = render({
      updatedAt: at("2026-12-17T10:04:05Z"),
      now: at("2026-12-17T10:05:05Z"),
      refreshError: true,
    });
    expect(html).toContain('data-testid="qp-updated"');
    expect(html).toContain('data-testid="qp-refresh-failed"');
    expect(html).toContain("Refresh failed");
    expect(html).toContain("Showing the last successful data");
  });

  it("offers a manual refresh next to the timestamp", () => {
    const html = render({ updatedAt: at("2026-12-17T10:04:05Z") });
    expect(html).toContain('data-testid="qp-footer-refresh"');
    expect(html).toContain('aria-label="Refresh"');
  });

  it("shows a placeholder before the first successful update", () => {
    const html = render({ updatedAt: null });
    expect(html).toContain('data-testid="qp-updated"');
    expect(html).toContain("Not updated yet");
  });

  it("marks a refresh that is still running", () => {
    const html = render({
      updatedAt: at("2026-12-17T10:04:05Z"),
      now: at("2026-12-17T10:04:10Z"),
      refreshing: true,
    });
    expect(html).toContain('data-refreshing="true"');
    expect(html).toContain("Updating…");
  });
});
