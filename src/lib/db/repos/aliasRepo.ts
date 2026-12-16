import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { makeKv } from "../helpers/kvStore.js";
import { setCapabilityOverrides } from "engine/providers/capabilities.js";
import { ALIAS_TO_ID } from "@/shared/constants/providers.js";

const aliasKv = makeKv("modelAliases");
const customKv = makeKv("customModels");
const capsOverrideKv = makeKv("modelCapsOverrides");

// modelAliases: key=alias, value=modelString
export async function getModelAliases() {
  return await aliasKv.getAll();
}

export async function setModelAlias(alias, model) {
  await aliasKv.set(alias, model);
}

export async function deleteModelAlias(alias) {
  await aliasKv.remove(alias);
}

// customModels: key=`${providerAlias}|${id}|${type}`, value=full model object
function customKey(providerAlias, id, type) {
  return `${providerAlias}|${id}|${type}`;
}

export async function getCustomModels() {
  const all = await customKv.getAll();
  return Object.values(all);
}

function upsertCustomModelInTx(db, { providerAlias, id, type = "llm", name, caps, transport }: any) {
  const k = customKey(providerAlias, id, type);
  const row = db.get(`SELECT value FROM kv WHERE scope = 'customModels' AND key = ?`, [k]);
  if (row) {
    const prev = parseJson(row.value) || {};
    const next = { ...prev, ...(name ? { name } : {}), ...(caps ? { caps } : {}), ...(transport ? { transport } : {}) };
    db.run(`UPDATE kv SET value = ? WHERE scope = 'customModels' AND key = ?`, [stringifyJson(next), k]);
    return false;
  }
  const value = stringifyJson({ providerAlias, id, type, name: name || id, ...(caps ? { caps } : {}), ...(transport ? { transport } : {}) });
  db.run(`INSERT INTO kv(scope, key, value) VALUES('customModels', ?, ?)`, [k, value]);
  return true;
}

// Atomic upsert inside transaction to prevent duplicate races.
// Re-adding an existing model updates caps/name/transport without resetting omitted fields.
export async function addCustomModel(item: any) {
  const db = await getAdapter();
  let added = false;
  db.transaction(() => {
    added = upsertCustomModelInTx(db, item);
  });
  return added;
}

// Atomic batch upsert inside a single transaction for bulk model imports
export async function addCustomModelsBatch(items: any[]) {
  if (!Array.isArray(items) || items.length === 0) {
    return { addedCount: 0, updatedCount: 0 };
  }
  const db = await getAdapter();
  let addedCount = 0;
  let updatedCount = 0;
  db.transaction(() => {
    for (const item of items) {
      if (!item?.providerAlias || !item?.id) continue;
      if (upsertCustomModelInTx(db, item)) addedCount += 1;
      else updatedCount += 1;
    }
  });
  return { addedCount, updatedCount };
}

export async function deleteCustomModel({ providerAlias, id, type = "llm" }: any) {
  await customKv.remove(customKey(providerAlias, id, type));
}

// Replace/update a custom model atomically, including switching type (e.g. llm <-> stt)
export async function replaceCustomModel({
  providerAlias,
  id,
  previousType,
  type = "llm",
  name,
  caps,
  transport,
}: any) {
  const db = await getAdapter();
  db.transaction(() => {
    const oldType = previousType || type;
    const oldKey = customKey(providerAlias, id, oldType);
    const prevRow = db.get(`SELECT value FROM kv WHERE scope = 'customModels' AND key = ?`, [oldKey]);
    const prev = prevRow ? (parseJson(prevRow.value) || {}) : {};
    if (previousType && previousType !== type) {
      db.run(`DELETE FROM kv WHERE scope = 'customModels' AND key = ?`, [oldKey]);
    }
    const nextKey = customKey(providerAlias, id, type);
    // Merge semantics, like upsertCustomModelInTx(): a caller that omits the
    // capabilities keeps the stored ones instead of silently erasing them.
    // Two writers of the same table must not disagree about what an update
    // means, or a partial update looks like a wipe.
    const nextCaps = caps ?? prev.caps;
    const nextTransport = transport ?? (type === "stt" && oldType === "stt" ? prev.transport : undefined);
    const nextValue = stringifyJson({
      providerAlias,
      id,
      type,
      name: name || prev.name || id,
      ...(nextCaps ? { caps: nextCaps } : {}),
      ...(type === "stt" && nextTransport ? { transport: nextTransport } : {}),
    });
    db.run(
      `INSERT INTO kv(scope, key, value) VALUES('customModels', ?, ?) ON CONFLICT(scope, key) DO UPDATE SET value = excluded.value`,
      [nextKey, nextValue],
    );
  });
}

function capsOverrideKey(providerAlias: string, id: string) {
  return `${providerAlias}|${id}`;
}

export async function getModelCapsOverrides() {
  return await capsOverrideKv.getAll();
}

/**
 * Push the stored capability overrides into the routing engine.
 *
 * The engine enforces the limits synchronously (max_tokens clamping, history
 * trimming), so it keeps the current map in memory; the dashboard owns the
 * storage. The override is stored under the provider's alias while the engine
 * may know the provider by its id, so both spellings are pushed.
 *
 * @returns {Promise<Record<string, any>>} The map now in force
 */
export async function syncModelCapsOverrides() {
  const overrides = await getModelCapsOverrides();
  const expanded: Record<string, any> = {};
  for (const [key, value] of Object.entries(overrides || {})) {
    if (!value || typeof value !== "object") continue;
    expanded[key] = value;
    const [alias, id] = key.split("|");
    const providerId = alias ? ALIAS_TO_ID[alias] : undefined;
    if (providerId && id) expanded[`${providerId}|${id}`] = value;
  }
  setCapabilityOverrides(expanded);
  return expanded;
}

export async function setModelCapsOverride({ providerAlias, id, caps }: any) {
  if (!providerAlias || !id || !caps) return;
  await capsOverrideKv.set(capsOverrideKey(providerAlias, id), caps);
  await syncModelCapsOverrides();
}

export async function deleteModelCapsOverride({ providerAlias, id }: any) {
  if (!providerAlias || !id) return;
  await capsOverrideKv.remove(capsOverrideKey(providerAlias, id));
  await syncModelCapsOverrides();
}
