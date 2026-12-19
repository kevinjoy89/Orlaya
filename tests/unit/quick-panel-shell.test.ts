import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

describe("quick panel shell wiring", () => {
  it("verifies the current A5 direct left-click selftest contract", () => {
    const script = read("desktop-tauri/scripts/verify-shell.mjs");
    const currentA5Markers = [
      "[selftest][tray] PASS left-click-shows-panel-idempotently",
      "[selftest][tray] PASS left-click-opens-main-idempotently",
      "[selftest][tray] PASS menu-rebuild-keeps-left-click",
      "[selftest][tray] DONE passed=3 failed=0",
    ];
    for (const marker of currentA5Markers) {
      expect(script).toContain(marker);
    }
    const oldA5Log = [
      "[selftest][tray] PASS single-click-shows-panel-fast",
      "[selftest][tray] PASS single-click-toggles-panel-closed",
      "[selftest][tray] PASS double-click-opens-main-without-panel",
      "[selftest][tray] PASS rapid-clicks-open-main-once",
      "[selftest][tray] PASS menu-rebuild-keeps-click",
      "[selftest][tray] DONE passed=5 failed=0",
    ].join("\\n");
    expect(script).not.toContain("single-click-shows-panel-fast");
    expect(script).not.toContain("double-click-opens-main-without-panel");
    expect(script).not.toContain("DONE passed=5 failed=0");
    expect(currentA5Markers.every((marker) => oldA5Log.includes(marker))).toBe(false);
  });
  const css = read("src/panel/pages/quick-panel/quick-panel.css");

  it("uses the teal-green palette and a dark theme token block", () => {
    expect(css).toContain("--qp-ink: #0f766e");
    expect(css).toContain("--qp-ink: #5eead4");
    expect(css).toContain("html.dark .quick-panel");
    expect(css).toContain("--qp-surface: #262626");
  });

  it("keeps header and footer fixed around a scrollable middle region", () => {
    expect(css).toMatch(/grid-template-rows:\s*auto auto minmax\(0, 1fr\) auto/);
    expect(css).toMatch(/\.qp-main\s*\{[^}]*overflow:\s*auto/);
    expect(css).toMatch(/\.qp-main\s*\{[^}]*min-height:\s*0/);
  });

  it("keeps the panel free of page-transition animation", () => {
    expect(css).not.toContain("@keyframes qp-open");
    expect(css).not.toContain("animation: qp-open");
  });

  it("keeps the Laceflower mark colors available without the dashboard stylesheet", () => {
    expect(css).toContain("stroke-\\[\\#185748\\]");
    expect(css).toContain("fill-\\[\\#3b8d6f\\]");
  });

  it("ships a dedicated HTML entry with the pre-paint theme restore", () => {
    const html = read("src/panel/quick-panel.html");
    expect(html).toContain('src="/quick-panel.tsx"');
    expect(html).toContain("localStorage.getItem('theme')");
    expect(html).not.toContain('src="/main.tsx"');
    const entry = read("src/panel/quick-panel.tsx");
    expect(entry).toContain("ThemeProvider");
    expect(entry).toContain("QuickPanelPage");
    expect(entry).not.toContain("ShellSettingsHost");
    const vite = read("vite.config.ts");
    expect(vite).toContain('"quick-panel": resolve(REPO_ROOT, "src/panel/quick-panel.html")');
  });

  it("reopening resets the scroll position and page, and Escape asks the shell to hide", () => {
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    expect(page).toContain("orlaya:quick-panel-shown");
    expect(page).toContain("main.scrollTop = 0");
    // The page a reopen restores comes from the shell preferences: the
    // remembered page when remembering is on, the configured default otherwise
    expect(page).toContain("resolveReopenTab");
    expect(page).toContain("resolveInitialTab");
    expect(page).toContain('event.key !== "Escape"');
    expect(page).toContain("quickPanelBridge.hide()");
    const rust = read("desktop-tauri/src-tauri/src/shell/quick_panel.rs");
    expect(rust).toContain("orlaya:quick-panel-shown");
    expect(rust).toContain("pub fn quick_panel_hide");
    expect(rust).toContain("pub async fn quick_panel_open_main");
  });

  it("uses the footer as an exit action in every supported locale", () => {
    const view = read("src/panel/pages/quick-panel/QuickPanelView.tsx");
    const strings = read("src/panel/pages/quick-panel/strings.ts");
    const bridge = read("src/panel/pages/quick-panel/bridge.ts");
    expect(view).toContain("onExit?.()");
    expect(view).not.toContain("data-open-target={tabMainTarget(activeTab)}");
    expect(strings).toContain('en: "Exit Orlaya"');
    expect(strings).toContain('"zh-CN": "退出 Orlaya"');
    expect(strings).toContain('"zh-TW": "退出 Orlaya"');
    expect(bridge).toContain('invoke<void>("quick_panel_exit")');
  });

  it("routes quick panel exit through the idempotent shell quit lifecycle", () => {
    const rust = read("desktop-tauri/src-tauri/src/shell/quick_panel.rs");
    const main = read("desktop-tauri/src-tauri/src/main.rs");
    expect(rust).toContain("pub fn quick_panel_exit(app: AppHandle)");
    expect(rust).toContain("super::window::quit(&app)");
    expect(main).toContain("shell::quick_panel::quick_panel_exit");
    expect(main).toContain('"allow-quick-panel-exit"');
  });

  it("only exposes the narrow quick panel bridge calls", () => {
    const bridge = read("src/panel/pages/quick-panel/bridge.ts");
    const commands = [...bridge.matchAll(/invoke<[^>]*>\(\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(commands.sort()).toEqual([
      "quick_panel_exit",
      "quick_panel_hide",
      "quick_panel_notify_alert",
      "quick_panel_notify_preference",
      "quick_panel_notify_request_permission",
      "quick_panel_open_main",
      "quick_panel_set_content_height",
      "quick_panel_tray_defaults",
    ]);
    expect(bridge).not.toContain("shell_get_settings");
    expect(bridge).not.toContain("shell_set_settings");
    // The panel preferences arrive through the same read-only answer, because
    // the panel ACL grants no settings command at all
    expect(bridge).toContain("QuickPanelTrayDefaults");
    expect(bridge).toContain("autoRefresh");
    expect(bridge).toContain("refreshInterval");
    // The notification commands carry codes only: the panel never builds the
    // copy that reaches the OS notification surface
    expect(bridge).toContain("notifyAlert");
    expect(bridge).toContain("notifyPreference");
  });

  it("keeps the native panel height fixed while the content scrolls", () => {
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    expect(page).not.toContain("useQuickPanelContentHeight");
    expect(page).not.toContain("setContentHeight");
    expect(css).toMatch(/\.qp-main\s*\{[^}]*overflow:\s*auto/);
  });

  it("keeps the lifecycle temporary and the shell permission surface narrow", () => {
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    const view = read("src/panel/pages/quick-panel/QuickPanelView.tsx");
    const bridge = read("src/panel/pages/quick-panel/bridge.ts");
    const rust = read("desktop-tauri/src-tauri/src/shell/quick_panel.rs");
    const state = read("desktop-tauri/src-tauri/src/shell/quick_panel_state.rs");
    const main = read("desktop-tauri/src-tauri/src/main.rs");
    const plan = read("docs/plans/quick-panel.md");
    const adr = read("docs/adr/0002-quick-panel-window.md");

    for (const source of [page, view, bridge, rust, state, main]) {
      expect(source).not.toMatch(/QuickPanelPin|quick_panel_(?:pin_state|set_pinned|start_drag)/);
      expect(source).not.toMatch(/is_pinned|set_always_on_top|start_dragging|dragged_position|PlacementIntent/);
    }
    expect(page).not.toContain("onHide");
    expect(plan).not.toMatch(/固定后置顶可拖|未固定时|固定与拖动位置|固定与取消/);
    expect(adr).not.toMatch(/置顶|拖动|固定状态|位置记忆/);

    expect(rust).toContain("placement::place_panel");
    expect(rust).toContain("pub(super) fn on_focus_lost");
    expect(rust).toContain("hide(app)");
    expect(main).toContain("allow-quick-panel-set-content-height");
    expect(main).not.toContain("allow-quick-panel-set-pinned");
    expect(main).not.toContain("allow-quick-panel-start-drag");
  });
});
