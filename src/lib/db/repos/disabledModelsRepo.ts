import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

const SCOPE_DISABLED = "disabledModels";
const SCOPE_DELETED = "deletedModels";

async function getScopeMap(scope: string) {
  const db = await getAdapter();
  const rows = db.all(`SELECT key, value FROM kv WHERE scope = ?`, [scope]);
  const out: Record<string, string[]> = {};
  for (const r of rows) out[r.key] = parseJson(r.value, []);
  return out;
}

async function getScopeListByProvider(scope: string, providerAlias: string) {
  const db = await getAdapter();
  const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [scope, providerAlias]);
  return row ? (parseJson(row.value, []) || []) : [];
}

function addIdsInScopeTx(db: any, scope: string, providerAlias: string, ids: string[]) {
  const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [scope, providerAlias]);
  const current = row ? (parseJson(row.value, []) || []) : [];
  const merged = [...new Set([...current, ...ids])];
  db.run(
    `INSERT INTO kv(scope, key, value) VALUES(?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
    [scope, providerAlias, stringifyJson(merged)],
  );
}

function removeIdsInScopeTx(db: any, scope: string, providerAlias: string, ids: string[]) {
  if (!Array.isArray(ids) || ids.length === 0) {
    db.run(`DELETE FROM kv WHERE scope = ? AND key = ?`, [scope, providerAlias]);
    return;
  }
  const row = db.get(`SELECT value FROM kv WHERE scope = ? AND key = ?`, [scope, providerAlias]);
  const current = row ? (parseJson(row.value, []) || []) : [];
  const removeSet = new Set(ids);
  const next = current.filter((id: string) => !removeSet.has(id));
  if (next.length === 0) {
    db.run(`DELETE FROM kv WHERE scope = ? AND key = ?`, [scope, providerAlias]);
  } else {
    db.run(
      `INSERT INTO kv(scope, key, value) VALUES(?, ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
      [scope, providerAlias, stringifyJson(next)],
    );
  }
}

export async function getDisabledModels() {
  return getScopeMap(SCOPE_DISABLED);
}

export async function getDisabledByProvider(providerAlias: string) {
  return getScopeListByProvider(SCOPE_DISABLED, providerAlias);
}

// Atomic read-merge-write inside a transaction (no JS yield mid-transaction).
export async function disableModels(providerAlias: string, ids: string[]) {
  if (!providerAlias || !Array.isArray(ids)) return;
  const db = await getAdapter();
  db.transaction(() => {
    addIdsInScopeTx(db, SCOPE_DISABLED, providerAlias, ids);
  });
}

export async function enableModels(providerAlias: string, ids: string[]) {
  if (!providerAlias) return;
  const db = await getAdapter();
  db.transaction(() => {
    removeIdsInScopeTx(db, SCOPE_DISABLED, providerAlias, ids);
  });
}

export async function getDeletedModels() {
  return getScopeMap(SCOPE_DELETED);
}

export async function getDeletedByProvider(providerAlias: string) {
  return getScopeListByProvider(SCOPE_DELETED, providerAlias);
}

// Permanently hide built-in models and drop any stale disabled entries for them
export async function deleteBuiltInModels(providerAlias: string, ids: string[]) {
  if (!providerAlias || !Array.isArray(ids) || ids.length === 0) return;
  const db = await getAdapter();
  db.transaction(() => {
    addIdsInScopeTx(db, SCOPE_DELETED, providerAlias, ids);
    removeIdsInScopeTx(db, SCOPE_DISABLED, providerAlias, ids);
  });
}

export async function restoreDeletedModels(providerAlias: string, ids: string[]) {
  if (!providerAlias) return;
  const db = await getAdapter();
  db.transaction(() => {
    removeIdsInScopeTx(db, SCOPE_DELETED, providerAlias, ids);
  });
}
