// Initialization script for the restricted quick panel window.
//
// It only publishes the application locale/platform to the page and mirrors
// the locale into the shared cookie. It deliberately exposes no IPC helpers:
// the quick panel page calls its two narrow commands directly and never sees
// the main window's settings, updater, speedtest or context-menu bridge.
(() => {
  "use strict";

  const PLATFORM = "__ORLAYA_PLATFORM__";
  const APP_LOCALE = "__ORLAYA_APP_LOCALE__";

  // Only the gateway origin shares the dashboard locale cookie. The bundled
  // fallback page (tauri://localhost) must not receive it.
  const host = String(window.location.hostname || "");
  if ((host === "127.0.0.1" || host === "localhost") && APP_LOCALE) {
    try {
      document.cookie =
        "locale=" + encodeURIComponent(APP_LOCALE) + "; path=/; max-age=31536000";
    } catch (e) {
      console.warn("[orlaya-shell] quick panel locale cookie failed", e);
    }
  }

  const existing = window.orlayaShell || {};
  Object.assign(existing, {
    platform: existing.platform || PLATFORM,
    locale: existing.locale || APP_LOCALE,
    quickPanel: true,
  });
  if (!window.orlayaShell) {
    window.orlayaShell = existing;
  }
})();
