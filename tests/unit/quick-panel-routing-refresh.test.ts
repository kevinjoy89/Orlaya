// The footer refresh gesture must reach the routing tab too.
//
// The panel dispatches one window event per manual refresh; every data tab
// listens for it while it is active, so a refresh never only updates the tab
// that happened to be visible first.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

describe("routing tab manual refresh", () => {
  it("listens for the shared refresh event and re-reads the summary", () => {
    const page = read("src/panel/pages/quick-panel/RoutingPage.tsx");
    expect(page).toContain("QUICK_PANEL_REFRESH_EVENT");
    expect(page).toContain("addEventListener(QUICK_PANEL_REFRESH_EVENT");
    expect(page).toContain("removeEventListener(QUICK_PANEL_REFRESH_EVENT");
    expect(page).toContain("void refresh()");
  });

  it("keeps the shared event name in one place", () => {
    const events = read("src/panel/pages/quick-panel/quota/events.ts");
    expect(events).toContain('QUICK_PANEL_REFRESH_EVENT = "orlaya:quick-panel-refresh"');
    expect(events).toContain('QUICK_PANEL_HIDDEN_EVENT = "orlaya:quick-panel-hidden"');
  });
});
