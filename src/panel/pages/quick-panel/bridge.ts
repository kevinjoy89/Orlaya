// Thin wrapper around the narrow quick panel IPC surface.
//
// The quick panel receives only these three commands in its capability; every
// other main-window command is denied by the ACL for this window.

function invoke<T = unknown>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const internals = (globalThis as any).__TAURI_INTERNALS__;
  if (!internals || typeof internals.invoke !== "function") {
    return Promise.reject(new Error(`quick panel IPC unavailable: ${cmd}`));
  }
  return internals.invoke(cmd, args || {});
}

export type QuickPanelMainTarget =
  | "dashboard"
  | "quota"
  | "usage"
  | "routing"
  | "login"
  | "settings";

export const quickPanelBridge = {
  /** Collapse the panel without touching the main window. */
  hide: () => invoke<void>("quick_panel_hide"),
  /** Hide the panel, reveal the main window and focus the requested section. */
  openMain: (target: QuickPanelMainTarget) => invoke<void>("quick_panel_open_main", { target }),
  /** Read the tray data source and period the panel follows by default. */
  trayDefaults: () => invoke<unknown>("quick_panel_tray_defaults"),
};
