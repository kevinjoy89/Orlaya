// Verify schema migration chain runs correctly across versions.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

let tempDir;
const originalDataDir = process.env.DATA_DIR;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "Orlaya-mig-"));
  process.env.DATA_DIR = tempDir;
  // Reset global singleton so each test gets fresh adapter pointed at tempDir
  delete global._dbAdapter;
  vi.resetModules();
});

afterEach(() => {
  // Close adapter to release file handles before rm
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("Schema migrations", () => {
  it("fresh DB → applies migrations & stamps schemaVersion", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const { latestVersion } = await import("@/lib/db/migrations/index.js");
    const db = await getAdapter();
    const row = db.get(`SELECT value FROM _meta WHERE key='schemaVersion'`);
    expect(parseInt(row.value, 10)).toBe(latestVersion());

    const tables = db.all(`SELECT name FROM sqlite_master WHERE type='table'`).map(t => t.name);
    expect(tables).toEqual(expect.arrayContaining([
      "_meta", "settings", "providerConnections", "providerNodes",
      "proxyPools", "apiKeys", "combos", "kv", "usageHistory", "usageDaily", "requestDetails",
    ]));
  });

  it("existing DB at older schemaVersion → re-applies pending migrations on restart", async () => {
    // 1st boot
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    db.run(`INSERT INTO settings(id, data) VALUES(1, ?) ON CONFLICT(id) DO UPDATE SET data = excluded.data`, [
      JSON.stringify({
        foo: "bar",
        tunnelEnabled: true,
        tunnelUrl: "https://legacy.example.com",
        tunnelProvider: "cloudflare",
        tailscaleEnabled: true,
        tailscaleUrl: "https://legacy-tailscale.example.com",
        tunnelDashboardAccess: false,
      }),
    ]);
    db.run(`UPDATE _meta SET value = '0' WHERE key = 'schemaVersion'`);
    db.close?.();

    // 2nd boot: full reset to simulate process restart
    delete global._dbAdapter;
    vi.resetModules();
    const { getAdapter: getAdapter2 } = await import("@/lib/db/driver.js");
    const { latestVersion } = await import("@/lib/db/migrations/index.js");
    const db2 = await getAdapter2();
    const row = db2.get(`SELECT value FROM _meta WHERE key='schemaVersion'`);
    expect(parseInt(row.value, 10)).toBe(latestVersion());

    const settings = db2.get(`SELECT data FROM settings WHERE id=1`);
    expect(JSON.parse(settings.data)).toEqual({ foo: "bar" });
  });

  it("fresh DB + legacy db.json → imports data automatically", async () => {
    // Simulate user upgrading: place legacy JSON in DATA_DIR before first boot
    const legacy = {
      settings: {
        foo: "legacy-value",
        tunnelEnabled: true,
        tunnelUrl: "https://legacy.example.com",
        tailscaleEnabled: true,
        tailscaleUrl: "https://legacy-tailscale.example.com",
        tunnelDashboardAccess: false,
      },
      apiKeys: [{ id: "k1", key: "abc", name: "test", createdAt: new Date().toISOString() }],
      modelAliases: { "gpt-4": "gpt-4-turbo" },
    };
    fs.writeFileSync(path.join(tempDir, "db.json"), JSON.stringify(legacy));

    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();

    const settings = db.get(`SELECT data FROM settings WHERE id=1`);
    expect(JSON.parse(settings.data)).toEqual({ foo: "legacy-value" });

    const keys = db.all(`SELECT * FROM apiKeys`);
    expect(keys).toHaveLength(1);
    expect(keys[0].key).toBe("abc");

    const aliases = db.all(`SELECT * FROM kv WHERE scope='modelAliases'`);
    expect(aliases).toHaveLength(1);
  });

  it("auto-sync re-creates missing index when DB lacks it", async () => {
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db = await getAdapter();
    db.exec(`DROP INDEX IF EXISTS idx_pn_type`);
    expect(db.all(`PRAGMA index_list(providerNodes)`).map(i => i.name)).not.toContain("idx_pn_type");
    db.close?.();

    delete global._dbAdapter;
    vi.resetModules();
    const { getAdapter: getAdapter2 } = await import("@/lib/db/driver.js");
    const db2 = await getAdapter2();
    const idx = db2.all(`PRAGMA index_list(providerNodes)`).map(i => i.name);
    expect(idx).toContain("idx_pn_type");
  });
});

describe("Schema migrations", () => {
  // Builds a data.sqlite OUTSIDE the adapter (raw node:sqlite) so we can pin
  // arbitrary stale states — booting the adapter would run the full current
  // chain and erase the very state under test.
  function seedStaleDb(dir, { rows }) {
    fs.mkdirSync(path.join(dir, "db"), { recursive: true });
    const { DatabaseSync } = require("node:sqlite");
    const raw = new DatabaseSync(path.join(dir, "db", "data.sqlite"));
    raw.exec("CREATE TABLE _meta (key TEXT PRIMARY KEY, value TEXT)");
    raw.exec("INSERT INTO _meta (key, value) VALUES ('schemaVersion', '7')");
    raw.exec(`CREATE TABLE agent_usage_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      dedupeKey TEXT NOT NULL UNIQUE,
      tool TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      dateKey TEXT NOT NULL,
      inputTokens INTEGER DEFAULT 0,
      outputTokens INTEGER DEFAULT 0,
      cost REAL DEFAULT 0,
      createdAt TEXT NOT NULL
    )`);
    for (const r of rows) {
      raw.exec(
        `INSERT INTO agent_usage_events (dedupeKey, tool, timestamp, dateKey, createdAt)
         VALUES ('${r.key}', 'claude', '2026-11-19T00:00:00Z', '2026-11-19', '2026-11-19T00:00:00Z')`
      );
    }
    raw.close();
  }

  it("migration 008 adds a missing viaGateway column", async () => {
    seedStaleDb(tempDir, { rows: [{ key: "k2" }] });

    delete global._dbAdapter;
    vi.resetModules();
    const { getAdapter } = await import("@/lib/db/driver.js");
    const db2 = await getAdapter();

    const cols = db2.all("PRAGMA table_info(agent_usage_events)").map((c: any) => c.name);
    expect(cols).toContain("viaGateway");
    // Pre-existing rows read as direct (0), matching the old column default.
    const row = db2.get("SELECT viaGateway FROM agent_usage_events WHERE dedupeKey = 'k2'");
    expect(row.viaGateway).toBe(0);
    db2.close?.();
  });
});
