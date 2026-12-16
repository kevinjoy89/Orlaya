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

export interface QuickPanelPinState {
  pinned: boolean;
}

/**
 * Read-only answer of `quick_panel_tray_defaults`.
 *
 * It carries the tray defaults plus the quick panel preferences, because the
 * panel window may only invoke this narrow command and never the full shell
 * settings command. Every field is optional so a shell built before a field
 * existed still answers with the rest.
 */
export interface QuickPanelTrayDefaults {
  /** Tray usage data source: gateway / local */
  source?: string;
  /** Tray usage period: day / week / month / year / all */
  period?: string;
  /** Whether the panel polls while it is visible */
  autoRefresh?: boolean;
  /** Visible refresh interval as written by the shell: 15s / 30s / 60s */
  refreshInterval?: string;
  /** Page the panel opens on when the last page is not remembered */
  defaultPage?: string;
  /** Whether a reopen restores the last viewed page */
  rememberPage?: boolean;
}

/** Notification preference as the restricted panel may read it. */
export interface QuickPanelNotifyPreference {
  /** Whether the user turned anomaly notifications on */
  enabled?: boolean;
  /** Whether the OS permission prompt has already been shown */
  permissionAsked?: boolean;
  /** Live permission state: granted / denied / unknown */
  permission?: string;
}

/** Answer of one anomaly observation */
export interface QuickPanelNotifyResult {
  /** sent / disabled / duplicate / notAnAlert / denied / failed */
  outcome: string;
  /** Permission state after the attempt */
  permission: string;
}

export const quickPanelBridge = {
  /** Collapse the panel without touching the main window. */
  hide: () => invoke<void>("quick_panel_hide"),
  /** Hide the panel, reveal the main window and focus the requested section. */
  openMain: (target: QuickPanelMainTarget) => invoke<void>("quick_panel_open_main", { target }),
  /** Read the tray defaults and the quick panel preferences in one call. */
  trayDefaults: () => invoke<QuickPanelTrayDefaults>("quick_panel_tray_defaults"),
  /** Read the session-only pin flag from the shell. */
  pinState: () => invoke<QuickPanelPinState>("quick_panel_pin_state"),
  /** Pin or unpin the panel for this run. */
  setPinned: (pinned: boolean) => invoke<QuickPanelPinState>("quick_panel_set_pinned", { pinned }),
  /** Begin a native drag of the pinned panel header. */
  startDrag: () => invoke<void>("quick_panel_start_drag"),
  /** Report the natural content height in logical pixels. */
  setContentHeight: (height: number) =>
    invoke<void>("quick_panel_set_content_height", { height }),
  /** Read the anomaly notification switch and the live permission state. */
  notifyPreference: () => invoke<QuickPanelNotifyPreference>("quick_panel_notify_preference"),
  /** Ask the OS for notification permission (prompts at most once). */
  notifyRequestPermission: () =>
    invoke<QuickPanelNotifyPreference>("quick_panel_notify_request_permission"),
  /** Report one anomaly observation; the shell owns the copy and the dedup. */
  notifyAlert: (request: Record<string, unknown>) =>
    invoke<QuickPanelNotifyResult>("quick_panel_notify_alert", { request }),
};
