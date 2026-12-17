// Language and landing guard for the menu bar and tray settings.
//
// Two seams, each from a real rework:
//   1. the dictionary matches text nodes exactly (src/i18n/runtime.js), so a missing
//      entry silently shows English. Each new English source string is pinned in
//      both dictionaries and the translation is asserted to be Chinese;
//   2. the panel settings button must land on the tray section. The frontend only
//      sends target="settings" and the shell maps it to QUICK_PANEL_SETTINGS_SECTION;
//      renaming on either side breaks the link.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SECTIONS, normalizeSectionKey } from "@/shared/components/ShellSettingsModal";

const REPO = path.join(process.cwd(), "..");
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), "utf8");
const dict = (loc: string) =>
  JSON.parse(read(`public/i18n/literals/${loc}.json`)) as Record<string, string>;

const LOCALES = ["zh-CN", "zh-TW"] as const;

// English source strings from this section that runtime i18n translates. Hand-listed
// rather than reusing the extractor in shell-settings-i18n.test.ts: that one guards
// "every source string is in the dictionary", while this one guards "the translation
// matches the language" and needs exact expected values.
const TRAY_COPY = [
  "Menu bar & tray",
  "Tray behavior and quick panel preferences",
  "Left-click action",
  "What a single click on the tray icon does",
  "Toggle quick panel",
  "Open main window",
  "Tray Token Usage",
  "Show token usage next to the tray icon (macOS only)",
  "Tray data source",
  "Which source the tray number shows",
  "Display period",
  "Usage window to display",
  "Refresh interval",
  "How often to update the number",
  "Quick panel default page",
  "Which page the panel opens on",
  "Remember last page",
  "Reopen on the page you last viewed instead of the default",
  "Auto refresh",
  "Refresh the panel while it stays open",
  "Auto refresh interval",
  "How often the panel refreshes",
  "Tray usage display is available on macOS only",
  "Local session collection is off, so the tray number reads 0",
  "Day",
  "Week",
  "Month",
  "Year",
  "All",
  "30s",
  "1 min",
  "5 min",
  "15s",
  "60s",
  "Local Sessions",
  "Overview",
  "Quota",
  "Usage",
  "Routing",
];

describe("菜单栏与托盘文案已入典", () => {
  for (const loc of LOCALES) {
    it(`${loc} 覆盖本段的全部英文源串且译文为中文`, () => {
      const table = dict(loc);
      const missing = TRAY_COPY.filter((s) => !(s in table));
      expect(missing, `${loc} 未入典：${missing.join(", ")}`).toEqual([]);
      // Every translation contains Chinese. Proper names such as language labels are
      // excluded: they stay in their original form by convention, which is exactly
      // what runtime i18n does when it cannot find a key.
      const nonCjk = TRAY_COPY.filter((s) => !/[\u4e00-\u9fff]/.test(table[s]));
      expect(nonCjk, `${loc} 译文不含中文：${nonCjk.join(", ")}`).toEqual([]);
    });
  }

  it("简体与繁体的分段标题译文不同（不是复制粘贴）", () => {
    expect(dict("zh-CN")["Menu bar & tray"]).toBe("菜单栏与托盘");
    expect(dict("zh-TW")["Menu bar & tray"]).toBe("選單列與托盤");
  });

  it("默认页面四个选项在两份字典里都有译文", () => {
    const pages = ["Overview", "Quota", "Usage", "Routing"];
    for (const loc of LOCALES) {
      const table = dict(loc);
      for (const page of pages) {
        expect(table[page], `${loc}: ${page}`).toBeTruthy();
        expect(/[\u4e00-\u9fff]/.test(table[page]), `${loc}: ${page}`).toBe(true);
      }
    }
  });
});

describe("快捷面板的设置入口直达 tray 分组", () => {
  it("面板设置按钮传的 target 仍是 settings（壳层负责映射到 tray）", () => {
    const view = read("src/panel/pages/quick-panel/QuickPanelView.tsx");
    expect(view).toContain('openMain("settings")');
    // The target string is also typed as "settings" in the bridge
    const bridge = read("src/panel/pages/quick-panel/bridge.ts");
    expect(bridge).toContain('| "settings"');
    expect(bridge).toContain('invoke<void>("quick_panel_open_main", { target })');
  });

  it("壳层把 settings 映射到 tray 分组，而不是「上次停留的分段」", () => {
    const rust = read("desktop-tauri/src-tauri/src/shell/quick_panel.rs");
    expect(rust).toContain('pub const QUICK_PANEL_SETTINGS_SECTION: &str = "tray"');
    expect(rust).toContain(
      "open_settings(app, Some(QUICK_PANEL_SETTINGS_SECTION))",
    );
  });

  it("Rust 常量与前端分段表的 key 一致（改名不会静默失联）", () => {
    const rust = read("desktop-tauri/src-tauri/src/shell/quick_panel.rs");
    const section = rust.match(/QUICK_PANEL_SETTINGS_SECTION: &str = "([^"]+)"/)?.[1];
    expect(section).toBeTruthy();
    const keys = SECTIONS.map((s: { key: string }) => s.key);
    expect(keys, "壳层直达的分段必须真的存在于分段表").toContain(section);
    // The section is also a normalization fixed point, so an external spelling is not remapped
    expect(normalizeSectionKey(section)).toBe(section);
  });

  it("壳层事件把分段透传给设置宿主（detail.section → initialSection）", () => {
    const host = read("src/shared/components/ShellSettingsHost.tsx");
    expect(host).toContain("event?.detail?.section ?? event?.section");
    expect(host).toContain("initialSection={requested.section}");
  });
});
