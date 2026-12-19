// The quick panel's temporary filters must never reach the menu bar.
//
// The panel lets the user switch source and period for a single session; the
// tray follows the shell settings instead. This guard pins the direction of that
// data flow, because the tempting shortcut (write the panel's pick into the
// shell settings) would silently rewrite what the menu bar shows.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO = path.join(process.cwd(), "..");
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), "utf8");

describe("菜单栏指标与快捷面板的隔离", () => {
  it("快捷面板只读托盘默认值，不写托盘设置", () => {
    const bridge = read("src/panel/pages/quick-panel/bridge.ts");
    // The only tray channel is the defaults reader; there is no setTray* and no setSetting("tray...")
    expect(bridge).toContain("quick_panel_tray_defaults");
    expect(bridge).not.toMatch(/setSetting\(\s*"tray/);
    expect(bridge).not.toMatch(/setTray/);
  });

  it("壳层的 tray-defaults 命令只读设置", () => {
    const rust = read("desktop-tauri/src-tauri/src/shell/quick_panel.rs");
    const command = rust.slice(rust.indexOf("pub fn quick_panel_tray_defaults"));
    const body = command.slice(0, command.indexOf("\n}\n"));
    expect(body).toContain("crate::settings::read");
    expect(body).not.toContain("settings::write");
  });

  it("面板的临时筛选不落盘到壳设置", () => {
    // The panel keeps source and period in its own state and never calls the shell setSetting
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    expect(page).not.toMatch(/trayUsagePeriod/);
    expect(page).not.toMatch(/trayUsageSource/);
  });

  it("菜单栏指标沿用独立的刷新间隔档位", () => {
    const rust = read("desktop-tauri/src-tauri/src/shell/tray_usage.rs");
    // Metric polling uses trayUsageInterval, a separate set of steps from the panel timings
    expect(rust).toContain("interval_ms(&settings.tray_usage_interval)");
    expect(rust).toContain('"30s" => Duration::from_secs(30)');
    expect(rust).toContain('"5min" => Duration::from_secs(300)');
    const settings = read("desktop-tauri/src-tauri/src/settings.rs");
    expect(settings).toContain('pub const TRAY_USAGE_INTERVALS: [&str; 4] = ["15s", "30s", "1min", "5min"]');
    expect(settings).toContain('pub const QUICK_PANEL_REFRESH_INTERVALS: [&str; 4] = ["15s", "30s", "1min", "5min"]');
  });

  it("模板图标仍在，指标只改文字", () => {
    const tray = read("desktop-tauri/src-tauri/src/shell/tray.rs");
    expect(tray).toContain("icon_as_template");
    expect(tray).toContain("TRAY_TEMPLATE_PNG");
  });
});
