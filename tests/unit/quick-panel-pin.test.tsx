import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuickPanelPinButton } from "@/panel/pages/quick-panel/QuickPanelPinButton";
import { pinLabel, pinTitle } from "@/panel/pages/quick-panel/pinCopy";
import {
  normalizeReportedHeight,
  shouldReportHeight,
} from "@/panel/pages/quick-panel/contentHeight";

describe("quick panel pin copy", () => {
  it("labels pin and unpin in all three locales", () => {
    expect(pinLabel("en", false)).toBe("Pin panel");
    expect(pinLabel("en", true)).toBe("Unpin panel");
    expect(pinLabel("zh-CN", false)).toBe("固定面板");
    expect(pinLabel("zh-CN", true)).toBe("取消固定");
    expect(pinLabel("zh-TW", true)).toBe("取消固定");
    expect(pinTitle("en", false)).toBe("Pin panel");
    expect(pinTitle("zh-CN", true)).toContain("拖动");
  });
});

describe("QuickPanelPinButton", () => {
  it("renders an unpressed pin action by default", () => {
    const html = renderToStaticMarkup(
      <QuickPanelPinButton locale="en" pinned={false} />,
    );
    expect(html).toContain('data-testid="qp-pin"');
    expect(html).toContain('aria-label="Pin panel"');
    expect(html).toContain('aria-pressed="false"');
    expect(html).toContain('data-pinned="false"');
    expect(html).toContain('type="button"');
    expect(html).not.toContain("qp-icon-button-active");
  });

  it("renders the active pinned state with the drag hint", () => {
    const html = renderToStaticMarkup(
      <QuickPanelPinButton locale="en" pinned={true} onToggle={() => {}} />,
    );
    expect(html).toContain('aria-label="Unpin panel"');
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('data-pinned="true"');
    expect(html).toContain("qp-icon-button-active");
    expect(html).toContain("Drag the header to move");
    expect(html).toContain("<svg");
  });
});

describe("content height reporting", () => {
  it("rounds positive logical heights and clamps unreasonable values", () => {
    expect(normalizeReportedHeight(320.1)).toBe(321);
    expect(normalizeReportedHeight(680)).toBe(680);
    expect(normalizeReportedHeight(99999)).toBe(4096);
    expect(normalizeReportedHeight(-5)).toBe(0);
    expect(normalizeReportedHeight(Number.NaN)).toBe(0);
    expect(normalizeReportedHeight(Number.POSITIVE_INFINITY)).toBe(0);
  });

  it("only reports when the first height arrives or it changes by a pixel", () => {
    expect(shouldReportHeight(null, 320)).toBe(true);
    expect(shouldReportHeight(320, 320)).toBe(false);
    expect(shouldReportHeight(320, 321)).toBe(true);
    expect(shouldReportHeight(320, 319)).toBe(true);
    expect(shouldReportHeight(320, 0)).toBe(false);
    expect(shouldReportHeight(null, 0)).toBe(false);
  });
});
