// Remove deprecated tunnel and Tailscale settings from the persisted settings row.
// The related product features were removed; keeping the keys would leave stale
// configuration behind even though no code reads them anymore.
import { stripDeprecatedSettings } from "../helpers/deprecatedSettings.js";

export default {
  version: 6,
  name: "remove-tunnel-tailscale-settings",
  up(db: { all(sql: string): Array<{ data?: string; name?: string }>; run(sql: string, params?: unknown[]): unknown }) {
    // Older partial schemas (for example a v1 DB created before settings existed)
    // may not have the settings table yet; there is nothing to clean in that case.
    const table = db.all("SELECT name FROM sqlite_master WHERE type='table' AND name='settings'")[0];
    if (!table) return;

    const row = db.all("SELECT data FROM settings WHERE id = 1")[0];
    if (!row?.data) return;

    let settings: Record<string, unknown>;
    try {
      settings = JSON.parse(row.data);
    } catch {
      return;
    }
    if (!settings || typeof settings !== "object") return;

    if (stripDeprecatedSettings(settings)) {
      db.run("UPDATE settings SET data = ? WHERE id = 1", [JSON.stringify(settings)]);
    }
  },
};
