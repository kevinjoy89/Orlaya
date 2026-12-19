// Guard against a missing settings entry or a disconnected event handler
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel) => readFileSync(join(REPO, rel), "utf8");

const SIDEBAR = read("src/shared/components/Sidebar.tsx");
const HEADER = read("src/shared/components/Header.tsx");
const HOST = read("src/shared/components/ShellSettingsHost.tsx");
const PANEL_ENTRY = read("src/panel/main.tsx");

describe("设置入口接线", () => {
  // A substring match would accept events that never reach the settings host
  it("侧边栏底部入口发 orlaya:open-settings（精确事件名）", () => {
    const names = [...SIDEBAR.matchAll(/new Event\(\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(names).toContain("orlaya:open-settings");
    // Reject misspelled event names that share the same prefix
    const typos = names.filter((n) => n !== "orlaya:open-settings" && n.startsWith("orlaya:open-settings"));
    expect(typos, `疑似拼错的事件名：${typos.join(", ")}`).toEqual([]);
  });

  // The host must listen for the exact event emitted by the sidebar
  it("事件名与 ShellSettingsHost 监听的一致", () => {
    const hostEvent = HOST.match(/const OPEN_EVENT = "([^"]+)"/)?.[1];
    expect(hostEvent).toBe("orlaya:open-settings");
    // Include the quotes to exclude longer event names
    expect(SIDEBAR).toContain(`"${hostEvent}"`);
  });

  // The login screen also needs the settings host
  it("ShellSettingsHost 仍挂在 panel root", () => {
    expect(PANEL_ENTRY).toMatch(/ShellSettingsHost/);
  });

  // Screen-reader text alone would make settings harder to find visually
  it("入口带可见文字标签而非仅图标", () => {
    const start = SIDEBAR.indexOf("设置入口（系统区底部）");
    const btnStart = SIDEBAR.indexOf("<button", start);
    const btnEnd = SIDEBAR.indexOf("</button>", btnStart);
    const btn = SIDEBAR.slice(btnStart, btnEnd);
    // Keep the navigation icon alongside the visible label
    expect(btn).toMatch(/<NavIcon\b/);
    // A hidden label would still leave sighted users with just an icon
    const labelSpan = btn.match(/<span[^>]*>\s*Settings\s*<\/span>/);
    expect(labelSpan, "找不到可见的文字标签 span").not.toBeNull();
    expect(labelSpan[0]).not.toMatch(/sr-only|hidden|invisible/);
  });

  // The sidebar owns the only settings entry
  it("顶栏不再渲染设置齿轮（单一入口）", () => {
    expect(HEADER).not.toMatch(/SettingsButton/);
    expect(HEADER).not.toMatch(/aria-label="Settings"/);
  });

  // Close the drawer so it stays closed when the modal is dismissed
  it("点入口时收起抽屉", () => {
    const block = SIDEBAR.slice(SIDEBAR.indexOf("设置入口（系统区底部）"));
    expect(block).toMatch(/onClose/);
  });

  // Check the button alone because surrounding comments also mention the desktop bridge
  it("入口不直接依赖壳层桥（浏览器形态同样可用）", () => {
    const start = SIDEBAR.indexOf("设置入口（系统区底部）");
    const btnStart = SIDEBAR.indexOf("<button", start);
    const btnEnd = SIDEBAR.indexOf("</button>", btnStart);
    expect(btnStart).toBeGreaterThan(-1);
    expect(btnEnd).toBeGreaterThan(btnStart);
    const btn = SIDEBAR.slice(btnStart, btnEnd);
    expect(btn).not.toMatch(/orlayaShell/);
    expect(btn).toMatch(/orlaya:open-settings/);
  });
});

// Runtime translations require an exact match for the sidebar text
describe("设置入口文案 i18n", () => {
  it("「Settings」在 zh-CN / zh-TW 字典里有译文", () => {
    for (const [loc, expected] of [["zh-CN", "设置"], ["zh-TW", "設定"]]) {
      const dict = JSON.parse(read(`public/i18n/literals/${loc}.json`));
      expect(dict["Settings"], `${loc} 缺 Settings 条目`).toBe(expected);
    }
  });
});

// Two guards: the settings entry lands on the right section, and the shell really
// accepts every key the frontend writes.
//
// Landing: the panel only sends target="settings" and the shell owns the mapping to
// a concrete section. A rename on either side still opens settings but lands on the
// wrong section, which is a silent misplacement with no error to observe.
//
// Writable: every key the frontend passes to setSetting must appear in the shell's
// WRITABLE_SETTING_KEYS. Otherwise the shell rejects it (an error, or an unchanged
// payload) and the control moves while the preference is lost on restart.
describe("设置入口直达菜单栏与托盘分组", () => {
  const RUST_QUICK_PANEL = read("desktop-tauri/src-tauri/src/shell/quick_panel.rs");
  const RUST_COMMANDS = read("desktop-tauri/src-tauri/src/shell/commands.rs");
  const VIEW = read("src/panel/pages/quick-panel/QuickPanelView.tsx");
  const BRIDGE = read("src/panel/pages/quick-panel/bridge.ts");
  const MODAL = read("src/shared/components/ShellSettingsModal.tsx");

  it("面板设置按钮发 settings，壳层再映射到常量分段", () => {
    expect(VIEW).toContain('openMain("settings")');
    expect(BRIDGE).toContain('| "settings"');
    const section = RUST_QUICK_PANEL.match(
      /QUICK_PANEL_SETTINGS_SECTION: &str = "([^"]+)"/,
    )?.[1];
    expect(section).toBe("tray");
    expect(RUST_QUICK_PANEL).toContain(
      "open_settings(app, Some(QUICK_PANEL_SETTINGS_SECTION))",
    );
    // The modal section table must contain it, or initialSection falls back to general
    const table = MODAL.slice(
      MODAL.indexOf("export const SECTIONS = ["),
      MODAL.indexOf("];", MODAL.indexOf("export const SECTIONS = [")),
    );
    const keys = [...table.matchAll(/key: "([a-z]+)"/g)].map((m) => m[1]);
    expect(keys).toContain(section);
  });

  it("前端写入的每个壳层设置键都在壳层可写白名单里", () => {
    // Collect key names from the setSetting call sites in TraySettings and GeneralSettings
    const sources = [
      read("src/shared/components/settings/TraySettings.tsx"),
      read("src/shared/components/settings/QuickPanelRefreshSettings.tsx"),
      read("src/shared/components/settings/GeneralSettings.tsx"),
    ].join("\n");
    // Both the direct `onSettingChange?.("key", v)` call and a local wrapper
    // named `changeSetting("key", v)` (used to broadcast a save to the open
    // quick panel window) must be counted, otherwise a wrapped write silently
    // drops out of this allow-list check
    const written = new Set(
      [
        ...sources.matchAll(/onSettingChange(?:\?\.)?\(\s*"([A-Za-z]+)"/g),
        ...sources.matchAll(/\bchangeSetting\(\s*"([A-Za-z]+)"/g),
      ].map((m) => m[1]),
    );
    expect(written.has("trayUsageInterval")).toBe(true);
    expect(written.size).toBeGreaterThanOrEqual(9);
    const writable = new Set(
      [
        ...RUST_COMMANDS
          .slice(
            RUST_COMMANDS.indexOf("const WRITABLE_SETTING_KEYS"),
            RUST_COMMANDS.indexOf("];", RUST_COMMANDS.indexOf("const WRITABLE_SETTING_KEYS")),
          )
          .matchAll(/"([A-Za-z]+)"/g),
      ].map((m) => m[1]),
    );
    expect(writable.size).toBeGreaterThanOrEqual(10);
    // launchAtLogin takes its own branch (it writes the system login item, not
    // shell-settings.json), so it is legitimately absent from the whitelist: that
    // list only covers keys persisted to disk.
    expect(RUST_COMMANDS).toContain('if key == "launchAtLogin"');
    const rejected = [...written].filter(
      (key) => key !== "launchAtLogin" && !writable.has(key),
    );
    expect(rejected, `壳层会拒绝这些键：${rejected.join(", ")}`).toEqual([]);
  });
});
