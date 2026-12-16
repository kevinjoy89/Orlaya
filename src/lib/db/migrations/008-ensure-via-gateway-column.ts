// Ensure `agent_usage_events.viaGateway` exists.
//
// Migration 002 creates the column and its index, so a database migrated from
// scratch already has them and this entry is a no-op. It only adds the column
// when an older database lacks it.
export default {
  version: 8,
  name: "ensure-via-gateway-column",
  up(db) {
    const table = db.all("SELECT name FROM sqlite_master WHERE type='table' AND name='agent_usage_events'")[0];
    if (!table) return;

    const columns = db.all("PRAGMA table_info(agent_usage_events)");
    const names = new Set(columns.map((c: { name: string }) => c.name));
    if (names.has("viaGateway")) return;

    db.run("DROP INDEX IF EXISTS idx_aue_via");
    db.run("ALTER TABLE agent_usage_events ADD COLUMN viaGateway INTEGER DEFAULT 0");
    db.run("CREATE INDEX IF NOT EXISTS idx_aue_via ON agent_usage_events(viaGateway)");
  },
};
