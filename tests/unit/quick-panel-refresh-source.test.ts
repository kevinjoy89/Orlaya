// The panel refresh preference comes from the desktop shell settings.
//
// The quick panel window may only invoke its narrow panel commands, so the
// preference arrives through the existing read-only `quick_panel_tray_defaults`
// command instead of `shell_get_settings` or a gateway settings round trip.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeTrayDefaults } from "@/panel/pages/quick-panel/overview";
import { parsePanelPreferences } from "@/panel/pages/quick-panel/refresh/refreshSettings";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

describe("panel preferences travel with the tray defaults", () => {
  it("parses the auto refresh and interval fields the shell command returns", () => {
    expect(
      parsePanelPreferences({
        source: "gateway",
        period: "day",
        autoRefresh: false,
        refreshInterval: "60s",
        defaultPage: "quota",
        rememberPage: true,
      }),
    ).toEqual({
      refresh: { autoRefresh: false, intervalSeconds: 60 },
      defaultPage: "quota",
      rememberPage: true,
    });
  });

  it("falls back to the documented defaults for a legacy shell answer", () => {
    // An older shell only answers source and period; the panel must still poll
    // every 30 seconds instead of dropping auto refresh
    expect(parsePanelPreferences({ source: "local", period: "month" })).toEqual({
      refresh: { autoRefresh: true, intervalSeconds: 30 },
      defaultPage: "overview",
      rememberPage: false,
    });
    expect(parsePanelPreferences(null)).toEqual({
      refresh: { autoRefresh: true, intervalSeconds: 30 },
      defaultPage: "overview",
      rememberPage: false,
    });
  });

  it("keeps the tray selection parsing untouched", () => {
    expect(normalizeTrayDefaults({ source: "local", period: "week" })).toEqual({
      source: "local",
      period: "week",
    });
    expect(
      normalizeTrayDefaults({
        source: "local",
        period: "week",
        autoRefresh: false,
        refreshInterval: "15s",
      }),
    ).toEqual({ source: "local", period: "week" });
  });
});

describe("panel refresh wiring stays inside the narrow bridge", () => {
  it("reads the preference from the tray defaults command, not from shell or gateway settings", () => {
    const hook = read("src/panel/pages/quick-panel/useQuickPanelRefresh.ts");
    expect(hook).toContain("quickPanelBridge.trayDefaults()");
    expect(hook).not.toContain("/api/settings");
    expect(hook).not.toContain("shell_get_settings");
    expect(hook).not.toContain("getSettings");
  });

  it("re-reads the shell answer on every reopen and after a settings save", () => {
    const hook = read("src/panel/pages/quick-panel/useQuickPanelRefresh.ts");
    // A reopen must pick up a preference changed in the main window while the
    // panel was hidden, and a save must reach the already open panel window
    expect(hook).toContain("QUICK_PANEL_SHOWN_EVENT");
    expect(hook).toContain("QUICK_PANEL_REFRESH_SETTINGS_EVENT");
    expect(hook).toContain("addEventListener(QUICK_PANEL_SHOWN_EVENT");
    expect(hook).toContain("removeEventListener(QUICK_PANEL_SHOWN_EVENT");
  });

  it("declares the extended answer on the bridge", () => {
    const bridge = read("src/panel/pages/quick-panel/bridge.ts");
    expect(bridge).toContain("QuickPanelTrayDefaults");
    expect(bridge).toContain("autoRefresh");
    expect(bridge).toContain("refreshInterval");
    expect(bridge).toContain("defaultPage");
    expect(bridge).toContain("rememberPage");
    expect(bridge).not.toContain("shell_get_settings");
  });

  it("keeps the gateway settings row free of the duplicated panel keys", () => {
    const settingsRepo = read("src/lib/db/repos/settingsRepo.ts");
    expect(settingsRepo).not.toContain("quickPanelAutoRefresh");
    expect(settingsRepo).not.toContain("quickPanelRefreshInterval");
    const route = read("src/server/routes/api/settings/route.ts");
    expect(route).not.toContain("quickPanelAutoRefresh");
    expect(route).not.toContain("quickPanelRefreshInterval");
  });

  it("ships the preference through the shell settings file only", () => {
    const rust = read("desktop-tauri/src-tauri/src/shell/quick_panel.rs");
    expect(rust).toContain("quickPanelAutoRefresh");
    expect(rust).toContain("quickPanelRefreshInterval");
    expect(rust).toContain("quickPanelDefaultPage");
    expect(rust).toContain("quickPanelRememberPage");
    // The command reads the shell settings document itself; the ACL assertion
    // in the same module still proves the panel cannot invoke the shell command
    expect(rust).toContain("allow-shell-get-settings");
  });
});
