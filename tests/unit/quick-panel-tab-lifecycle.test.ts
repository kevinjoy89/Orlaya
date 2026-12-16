import { describe, it, expect } from "vitest";
import { resolveQuotaEnabled } from "@/panel/pages/quick-panel/quota/QuotaSection";

describe("quota tab polling lifecycle", () => {
  it("polls only while the tab is active, the window is visible and the session is ready", () => {
    expect(resolveQuotaEnabled({ active: true, visible: true, sessionStatus: "ready" })).toBe(true);
  });

  it("stops dedicated polling as soon as the panel is collapsed", () => {
    expect(resolveQuotaEnabled({ active: true, visible: false, sessionStatus: "ready" })).toBe(false);
  });

  it("stops polling when another tab is active or the session is not ready", () => {
    expect(resolveQuotaEnabled({ active: false, visible: true, sessionStatus: "ready" })).toBe(false);
    for (const status of ["loading", "offline", "locked"] as const) {
      expect(resolveQuotaEnabled({ active: true, visible: true, sessionStatus: status })).toBe(false);
    }
  });
});
