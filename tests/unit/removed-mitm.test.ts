import { describe, expect, it } from "vitest";
import { DatabaseSync } from "node:sqlite";
import migration from "../../src/lib/db/migrations/009-remove-mitm.js";
import { stripProtectedSettings, mergeProtectedSettings } from "../../src/lib/db/protectedSettings.js";

const legacySettings = {
  mitmEnabled: true,
  mitmSudoEncrypted: "old-secret",
  mitmRouterBaseUrl: "http://localhost:20128",
  mitmCertInstalled: true,
  dnsToolEnabled: { antigravity: true },
  requireLogin: true,
  locale: "zh-CN",
};

describe("retired MITM configuration", () => {
  it("removes old persisted state while preserving other settings and aliases", () => {
    const db = new DatabaseSync(":memory:");
    try {
      db.exec("CREATE TABLE settings (id INTEGER PRIMARY KEY, data TEXT); CREATE TABLE kv (scope TEXT, key TEXT, value TEXT)");
      db.prepare("INSERT INTO settings VALUES (1, ?)").run(JSON.stringify(legacySettings));
      db.exec("INSERT INTO kv VALUES ('mitmAlias', 'antigravity', '{}'), ('modelAliases', 'chat', '\"ag/model\"')");
      const adapter = {
        run: (sql: string, params: unknown[] = []) => db.prepare(sql).run(...params as any[]),
        get: (sql: string) => db.prepare(sql).get(),
        all: (sql: string) => db.prepare(sql).all(),
      };
      migration.up(adapter);
      migration.up(adapter);
      const row = adapter.get("SELECT data FROM settings WHERE id = 1");
      expect(JSON.parse(row.data as string)).toEqual({ requireLogin: true, locale: "zh-CN" });
      expect(adapter.get("SELECT * FROM kv WHERE scope = 'mitmAlias'")).toBeUndefined();
      expect(adapter.get("SELECT * FROM kv WHERE scope = 'modelAliases'")).toBeDefined();
    } finally {
      db.close();
    }
  });

  it("prevents imports and exports from carrying retired settings", () => {
    expect(stripProtectedSettings(legacySettings)).toEqual({ requireLogin: true, locale: "zh-CN" });
    expect(mergeProtectedSettings(legacySettings, { password: "local" })).toEqual({
      requireLogin: true,
      locale: "zh-CN",
      password: "local",
    });
  });
});
