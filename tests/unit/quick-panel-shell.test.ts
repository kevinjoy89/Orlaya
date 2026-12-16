import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

describe("quick panel shell wiring", () => {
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

  it("fades and shifts the panel in, honoring reduced-motion preferences", () => {
    expect(css).toContain("@keyframes qp-open");
    expect(css).toMatch(/from\s*\{[^}]*opacity:\s*0[^}]*translateY\(-5px\)/);
    expect(css).toContain("animation: qp-open");
    expect(css).toContain("prefers-reduced-motion: reduce");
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

  it("only exposes the narrow quick panel bridge calls", () => {
    const bridge = read("src/panel/pages/quick-panel/bridge.ts");
    const commands = [...bridge.matchAll(/invoke<[^>]*>\(\s*"([^"]+)"/g)].map((m) => m[1]);
    expect(commands.sort()).toEqual([
      "quick_panel_hide",
      "quick_panel_notify_alert",
      "quick_panel_notify_preference",
      "quick_panel_notify_request_permission",
      "quick_panel_open_main",
      "quick_panel_pin_state",
      "quick_panel_set_content_height",
      "quick_panel_set_pinned",
      "quick_panel_start_drag",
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

  it("pins, drags and reports its content height through new modules only", () => {
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    expect(page).toContain("useQuickPanelWindow");
    expect(page).toContain("useQuickPanelContentHeight");
    expect(page).toContain("panelRef");
    const view = read("src/panel/pages/quick-panel/QuickPanelView.tsx");
    expect(view).toContain("QuickPanelPinButton");
    expect(view).toContain("onHeaderPointerDown");
    expect(view).toContain("qp-header-pinned");
    expect(view).toContain("data-pinned");
    const hook = read("src/panel/pages/quick-panel/useQuickPanelWindow.ts");
    expect(hook).toContain("quickPanelBridge");
    expect(hook).toContain(".setPinned(");
    expect(hook).toContain(".startDrag(");
    expect(hook).toContain("closest");
    expect(hook).toContain("event.button");
    expect(css).toContain(".qp-header-pinned");
    expect(css).toContain(".qp-icon-button-active");
    expect(css).toContain(".quick-panel.qp-measuring");
    expect(css).toMatch(/\.quick-panel\.qp-measuring\s*\{[^}]*height:\s*auto/);
  });
});
