// 菜单栏与托盘设置的多语言与直达守卫。
//
// 两条接缝各自对应一个真实返工：
//   1. 字典按文本节点精确匹配（src/i18n/runtime.js），缺条目会**静默显示英文**；
//      这里把「新分段出现的英文源串」逐条钉进两份字典，并断言译文真的是中文。
//   2. 快捷面板的设置按钮必须直达 tray 分段。前端只负责把 target 传成 "settings"，
//      由壳层映射到 QUICK_PANEL_SETTINGS_SECTION；两处任何一边改了名都会失联。
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { SECTIONS, normalizeSectionKey } from "@/shared/components/ShellSettingsModal";

const REPO = path.join(process.cwd(), "..");
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), "utf8");
const dict = (loc: string) =>
  JSON.parse(read(`public/i18n/literals/${loc}.json`)) as Record<string, string>;

const LOCALES = ["zh-CN", "zh-TW"] as const;

// 本段源码里会被 runtime i18n 翻译的英文源串。手写而不是复用
// shell-settings-i18n.test.ts 的抽取器：那一条守的是「全部源串都在字典里」，
// 这一条守的是「这两份字典里的译文对得上语言」，需要确切的期望值。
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
      // 每条译文都得含中文。语言名这类专名不在列表里：它们按惯例保留原文
      // （runtime i18n 找不到键会原样返回，正是想要的结果）。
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
    // target 字符串在 bridge 的类型里也必须是 "settings"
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
    // 该分段还得是归一化的固定点，否则外部传进来会被改成别的分段
    expect(normalizeSectionKey(section)).toBe(section);
  });

  it("壳层事件把分段透传给设置宿主（detail.section → initialSection）", () => {
    const host = read("src/shared/components/ShellSettingsHost.tsx");
    expect(host).toContain("event?.detail?.section ?? event?.section");
    expect(host).toContain("initialSection={requested.section}");
  });
});
