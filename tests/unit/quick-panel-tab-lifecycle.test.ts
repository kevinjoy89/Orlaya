import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { resolveQuotaEnabled } from "@/panel/pages/quick-panel/quota/QuotaSection";
import { resolveTabPolling } from "@/panel/pages/quick-panel/refresh/tabPolling";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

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

describe("shared tab polling predicate", () => {
  it("gates every data tab on the same three conditions", () => {
    expect(resolveTabPolling({ active: true, visible: true, sessionStatus: "ready" })).toBe(true);
    expect(resolveTabPolling({ active: false, visible: true, sessionStatus: "ready" })).toBe(false);
    expect(resolveTabPolling({ active: true, visible: false, sessionStatus: "ready" })).toBe(false);
    expect(resolveTabPolling({ active: true, visible: true, sessionStatus: "locked" })).toBe(false);
    // The quota tab delegates to the same predicate instead of duplicating it
    expect(resolveQuotaEnabled({ active: true, visible: false, sessionStatus: "ready" })).toBe(
      resolveTabPolling({ active: true, visible: false, sessionStatus: "ready" }),
    );
  });

  it("is the single source of the polling gate for the usage, quota and routing tabs", () => {
    for (const rel of [
      "src/panel/pages/quick-panel/usage/UsagePage.tsx",
      "src/panel/pages/quick-panel/quota/QuotaSection.tsx",
    ]) {
      const source = read(rel);
      expect(source, rel).toContain("resolveTabPolling");
      expect(source, rel).not.toContain('active && visible && sessionStatus === "ready"');
    }
  });
});
