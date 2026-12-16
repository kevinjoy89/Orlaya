// The panel opens on the page the shell preferences ask for.
//
// `rememberPage` restores the page the user last viewed in this run, and
// `defaultPage` is the fallback when nothing is remembered. Both arrive through
// the same read-only tray defaults answer that carries the refresh preference.
import { describe, it, expect } from "vitest";
import {
  QUICK_PANEL_TABS,
  resolveInitialTab,
  resolveReopenTab,
} from "@/panel/pages/quick-panel/defaultPage";
import { parsePanelPreferences } from "@/panel/pages/quick-panel/refresh/refreshSettings";

describe("initial tab from the shell preferences", () => {
  it("opens on the configured default page when the last page is not remembered", () => {
    expect(resolveInitialTab({ defaultPage: "quota", rememberPage: false, lastTab: null })).toBe(
      "quota",
    );
    expect(
      resolveInitialTab({ defaultPage: "routing", rememberPage: false, lastTab: "usage" }),
    ).toBe("routing");
  });

  it("restores the last viewed page when remembering is on", () => {
    expect(resolveInitialTab({ defaultPage: "quota", rememberPage: true, lastTab: "usage" })).toBe(
      "usage",
    );
  });

  it("falls back to the default page when remembering is on but nothing was viewed yet", () => {
    expect(resolveInitialTab({ defaultPage: "quota", rememberPage: true, lastTab: null })).toBe(
      "quota",
    );
  });

  it("never returns a page the panel does not have", () => {
    expect(
      resolveInitialTab({ defaultPage: "settings" as any, rememberPage: false, lastTab: null }),
    ).toBe("overview");
    expect(
      resolveInitialTab({ defaultPage: "overview", rememberPage: true, lastTab: "nope" as any }),
    ).toBe("overview");
    for (const tab of QUICK_PANEL_TABS) {
      expect(resolveInitialTab({ defaultPage: tab, rememberPage: false, lastTab: null })).toBe(tab);
    }
  });
});

describe("reopen tab", () => {
  it("resets to the same rule on every reopen, not to the remembered page twice", () => {
    // A reopen applies the rule again: remember mode keeps the page the user
    // left, default mode returns to the configured default even if the user
    // navigated away in this run
    expect(
      resolveReopenTab({ defaultPage: "overview", rememberPage: false, currentTab: "routing" }),
    ).toBe("overview");
    expect(
      resolveReopenTab({ defaultPage: "overview", rememberPage: true, currentTab: "routing" }),
    ).toBe("routing");
  });

  it("ignores an unknown current tab", () => {
    expect(
      resolveReopenTab({ defaultPage: "usage", rememberPage: true, currentTab: "bogus" as any }),
    ).toBe("usage");
  });
});

describe("preferences payload drives the tab", () => {
  it("reads the page preferences from the same shell answer as the refresh", () => {
    const parsed = parsePanelPreferences({
      source: "gateway",
      period: "day",
      autoRefresh: true,
      refreshInterval: "30s",
      defaultPage: "quota",
      rememberPage: true,
    });
    expect(parsed.defaultPage).toBe("quota");
    expect(parsed.rememberPage).toBe(true);
    expect(
      resolveInitialTab({
        defaultPage: parsed.defaultPage,
        rememberPage: parsed.rememberPage,
        lastTab: "routing",
      }),
    ).toBe("routing");
  });

  it("falls back to the overview page for a legacy shell answer", () => {
    const parsed = parsePanelPreferences({ source: "gateway", period: "day" });
    expect(parsed.defaultPage).toBe("overview");
    expect(parsed.rememberPage).toBe(false);
  });
});

describe("page wiring", () => {
  const read = (rel: string) =>
    require("node:fs").readFileSync(require("node:path").join(process.cwd(), "..", rel), "utf8");

  it("initializes the tab from the shell preference and resets it on every reopen", () => {
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    expect(page).toContain("resolveInitialTab");
    expect(page).toContain("resolveReopenTab");
    expect(page).toContain("refreshSettings.defaultPage");
    expect(page).toContain("refreshSettings.rememberPage");
    // The last viewed page is kept in memory for this run only
    expect(page).toContain("lastTabRef");
    expect(page).toContain("main.scrollTop = 0");
  });

  it("keeps the refresh preference in sync with the panel shown event", () => {
    const hook = read("src/panel/pages/quick-panel/useQuickPanelRefresh.ts");
    expect(hook).toContain("QUICK_PANEL_REFRESH_SETTINGS_EVENT");
    expect(hook).toContain("addEventListener");
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    // Every reopen re-reads the shell answer through the hook's loader
    expect(page).toContain("useQuickPanelRefresh");
  });
});
