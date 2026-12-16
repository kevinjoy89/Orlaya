import { parseJson } from "../helpers/jsonCol.js";
import { stripDeprecatedSettings } from "../helpers/deprecatedSettings.js";

export default {
  version: 9,
  name: "remove-mitm",
  up(db) {
    const kvTable = db.all("SELECT name FROM sqlite_master WHERE type='table' AND name='kv'")[0];
    if (kvTable) db.run("DELETE FROM kv WHERE scope = 'mitmAlias'");

    const settingsTable = db.all("SELECT name FROM sqlite_master WHERE type='table' AND name='settings'")[0];
    if (!settingsTable) return;

    const row = db.get("SELECT data FROM settings WHERE id = 1");
    if (!row?.data) return;

    const settings = parseJson(row.data, {});
    if (settings && typeof settings === "object" && stripDeprecatedSettings(settings)) {
      db.run("UPDATE settings SET data = ? WHERE id = 1", [JSON.stringify(settings)]);
    }
  },
};
