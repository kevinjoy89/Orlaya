// Gateway-backed panel refresh preferences for the quick panel window.
//
// The preference lives in the gateway settings row (quickPanelAutoRefresh /
// quickPanelRefreshInterval) because the panel window shares it with the main
// window's settings modal. The tray interval in the desktop shell settings is a
// separate control and never feeds this hook.

import { useEffect, useState } from "react";
import {
  DEFAULT_QUICK_PANEL_REFRESH,
  quickPanelRefreshIntervalMs,
  readQuickPanelRefreshSettings,
  type QuickPanelRefreshSettings,
} from "./refresh/refreshSettings";

/** Event the main window dispatches after saving a refresh preference. */
export const QUICK_PANEL_REFRESH_SETTINGS_EVENT = "orlaya:quick-panel-refresh-settings-changed";

const SETTINGS_PATH = "/api/settings";

export interface QuickPanelRefreshOptions {
  /** Only read while the gateway session is ready */
  enabled: boolean;
  /** Injectable settings fetcher for tests and embedding */
  fetchSettings?: (signal?: AbortSignal) => Promise<unknown>;
  /** Injectable window event target for tests */
  eventTarget?: Pick<Window, "addEventListener" | "removeEventListener">;
}

export interface QuickPanelRefreshResult {
  settings: QuickPanelRefreshSettings;
  /** Polling interval in milliseconds, or null when auto refresh is off */
  intervalMs: number | null;
}

async function defaultFetchSettings(signal?: AbortSignal): Promise<unknown> {
  const response = await fetch(SETTINGS_PATH, {
    cache: "no-store",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    signal,
  });
  if (!response.ok) throw new Error(`Settings request failed (${response.status})`);
  return response.json();
}

/**
 * Read the panel refresh preference and keep it in sync with the settings modal.
 *
 * A failed read keeps the last known preference instead of dropping to a
 * different polling rate, and the listener picks up changes made in the main
 * window while this window is hidden.
 *
 * @param options Session readiness, settings fetcher and event target
 * @return The active preference and its polling interval
 */
export function useQuickPanelRefresh(options: QuickPanelRefreshOptions): QuickPanelRefreshResult {
  const { enabled, fetchSettings = defaultFetchSettings, eventTarget } = options;
  const [settings, setSettings] = useState<QuickPanelRefreshSettings>(DEFAULT_QUICK_PANEL_REFRESH);

  useEffect(() => {
    if (!enabled) return;
    let active = true;
    const controller = new AbortController();
    const adopt = (payload: unknown) => {
      if (!active) return;
      setSettings(readQuickPanelRefreshSettings(payload));
    };
    fetchSettings(controller.signal)
      .then(adopt)
      .catch(() => {
        // Keep the current preference; a failed read must not change polling
      });
    const target =
      eventTarget ?? (typeof window !== "undefined" ? window : undefined);
    const reload = () => {
      fetchSettings()
        .then(adopt)
        .catch(() => {});
    };
    target?.addEventListener(QUICK_PANEL_REFRESH_SETTINGS_EVENT, reload);
    return () => {
      active = false;
      controller.abort();
      target?.removeEventListener(QUICK_PANEL_REFRESH_SETTINGS_EVENT, reload);
    };
  }, [enabled, fetchSettings, eventTarget]);

  return {
    settings,
    intervalMs: quickPanelRefreshIntervalMs(settings),
  };
}
