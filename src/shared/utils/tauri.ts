/**
 * Tauri desktop shell detection and IPC helpers.
 *
 * @author Orlaya
 * @since 2026-11-14
 */

/**
 * Check whether the current runtime is the Tauri desktop shell.
 *
 * @return {boolean} true when running inside the Tauri shell
 */
export function isTauriEnvironment(): boolean {
  return typeof window !== "undefined" && Boolean((window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
}

/**
 * Ask the desktop shell to refresh the tray usage summary immediately.
 *
 * This is a best-effort side effect: outside Tauri it is a no-op, and any IPC
 * failure is swallowed so page refresh behavior never depends on the tray.
 *
 * @return {Promise<void>} resolves after the best-effort request settles
 */
export async function notifyTrayUsageRefresh(): Promise<void> {
  if (!isTauriEnvironment()) return;
  try {
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("tray_usage_refresh");
  } catch {
    // Intentionally silent: tray refresh must never break the usage page
  }
}
