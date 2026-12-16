// Panel refresh preference for the quick panel window.
//
// The preference is a desktop shell setting stored next to the tray settings.
// The panel window may only invoke its narrow panel commands, so it reads the
// value from the existing read-only `quick_panel_tray_defaults` answer instead
// of the full shell settings command or a gateway settings round trip. The menu
// bar keeps its own tray interval and is never driven by this preference.

import { useEffect, useState } from "react";
import { quickPanelBridge } from "./bridge";
import {
  DEFAULT_QUICK_PANEL_REFRESH,
  parsePanelPreferences,
  quickPanelRefreshIntervalMs,
  type QuickPanelDefaultPage,
  type QuickPanelRefreshSettings,
} from "./refresh/refreshSettings";

/** Event the main window dispatches after saving a panel preference. */
export const QUICK_PANEL_REFRESH_SETTINGS_EVENT = "orlaya:quick-panel-refresh-settings-changed";

/** Event the shell dispatches whenever the reused window is shown again. */
const QUICK_PANEL_SHOWN_EVENT = "orlaya:quick-panel-shown";

export interface QuickPanelRefreshOptions {
  /** Only read while the gateway session is ready */
  enabled: boolean;
  /** Injectable tray-defaults loader for tests and embedding */
  loadDefaults?: () => Promise<unknown>;
  /** Injectable window event target for tests */
  eventTarget?: Pick<Window, "addEventListener" | "removeEventListener">;
}

export interface QuickPanelRefreshResult {
  settings: QuickPanelRefreshSettings;
  /** Polling interval in milliseconds, or null when auto refresh is off */
  intervalMs: number | null;
  /** Page the panel opens on when the last page is not remembered */
  defaultPage: QuickPanelDefaultPage;
  /** Whether a reopen restores the last viewed page */
  rememberPage: boolean;
}

/**
 * Read the panel preference from the shell and keep it in sync.
 *
 * A failed read keeps the last known preference instead of changing the polling
 * rate, and the listener picks up a change saved in the main window while this
 * window was hidden.
 *
 * @param options Session readiness, tray-defaults loader and event target
 * @return The active preference, its polling interval and the page preferences
 */
export function useQuickPanelRefresh(options: QuickPanelRefreshOptions): QuickPanelRefreshResult {
  const { enabled, loadDefaults, eventTarget } = options;
  const [settings, setSettings] = useState<QuickPanelRefreshSettings>(DEFAULT_QUICK_PANEL_REFRESH);
  const [defaultPage, setDefaultPage] = useState<QuickPanelDefaultPage>("overview");
  const [rememberPage, setRememberPage] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const load = loadDefaults ?? (() => quickPanelBridge.trayDefaults());
    const adopt = (payload: unknown) => {
      if (!active) return;
      const parsed = parsePanelPreferences(payload);
      setSettings(parsed.refresh);
      setDefaultPage(parsed.defaultPage);
      setRememberPage(parsed.rememberPage);
    };
    load()
      .then(adopt)
      .catch(() => {
        // Keep the current preference; a failed read must not change polling
      });
    const target = eventTarget ?? (typeof window !== "undefined" ? window : undefined);
    const reload = () => {
      load()
        .then(adopt)
        .catch(() => {});
    };
    // A save in the main window must reach the already open panel, and a
    // reopen must pick up a preference changed while the panel was hidden
    target?.addEventListener(QUICK_PANEL_REFRESH_SETTINGS_EVENT, reload);
    target?.addEventListener(QUICK_PANEL_SHOWN_EVENT, reload);
    return () => {
      active = false;
      target?.removeEventListener(QUICK_PANEL_REFRESH_SETTINGS_EVENT, reload);
      target?.removeEventListener(QUICK_PANEL_SHOWN_EVENT, reload);
    };
  }, [enabled, loadDefaults, eventTarget]);

  return {
    settings,
    intervalMs: quickPanelRefreshIntervalMs(settings),
    defaultPage,
    rememberPage,
  };
}
