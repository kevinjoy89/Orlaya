// Global window declarations for the panel shell.
// The desktop shell's preload injects `window.orlayaShell`; the panel and the
// i18n runtime attach their own flags. Method list mirrors the shell shim's
// exposed contract (desktop-tauri shim.js), typed loosely where payloads are
// shell-defined.
interface ShellUpdateResult {
  updateAvailable?: boolean;
  error?: string;
  version?: string;
  [key: string]: unknown;
}

interface ShellUpdateProgress {
  downloaded?: number;
  total?: number;
  percent?: number;
  [key: string]: unknown;
}

interface OrlayaShellApi {
  getSettings: () => Promise<Record<string, unknown>>;
  setSetting: (key: string, value: unknown) => Promise<Record<string, unknown>>;
  checkUpdate?: (force: boolean) => Promise<ShellUpdateResult | null>;
  downloadUpdate?: () => Promise<unknown>;
  installUpdate?: () => Promise<void>;
  cancelDownload?: () => Promise<unknown>;
  ignoreVersion?: (version: string) => Promise<unknown>;
  onUpdateAvailable?: (cb: (payload: ShellUpdateResult) => void) => () => void;
  onUpdateProgress?: (cb: (payload: any) => void) => () => void;
  onUpdateDownloaded?: (cb: (payload: unknown) => void) => () => void;
  onUpdateError?: (cb: (payload: any) => void) => () => void;
  onOpenSettings?: (cb: (...args: any[]) => void) => () => void;
  onDownloadSaved?: (cb: (payload: { path?: string }) => void) => () => void;
  [key: string]: unknown;
}

declare global {
  interface Window {
    /** Desktop-shell bridge injected by the Tauri preload (undefined in browsers). */
    orlayaShell?: OrlayaShellApi;
    /** Guard so the i18n runtime patches the dialog prototype only once. */
    __i18n_dialog_patched?: boolean;
  }
}

export {};
