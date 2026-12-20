import { createHash } from "node:crypto";
import { v4 as uuidv4 } from "uuid";
import { insertNewConnectionInTx } from "./connectionsRepo.js";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";

function rowToNode(row) {
  if (!row) return null;
  const extra = parseJson(row.data, {});
  return {
    ...extra,
    id: row.id,
    type: row.type,
    name: row.name,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function nodeToRow(n) {
  const { id, type, name, createdAt, updatedAt, ...rest } = n;
  return {
    id,
    type: type ?? null,
    name: name ?? null,
    data: stringifyJson(rest),
    createdAt,
    updatedAt,
  };
}

function upsert(db, n) {
  const r = nodeToRow(n);
  db.run(
    `INSERT INTO providerNodes(id, type, name, data, createdAt, updatedAt)
     VALUES(?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET
       type=excluded.type, name=excluded.name, data=excluded.data, updatedAt=excluded.updatedAt`,
    [r.id, r.type, r.name, r.data, r.createdAt, r.updatedAt]
  );
}

export async function getProviderNodes(filter = {}) {
  const db = await getAdapter();
  const where = [];
  const params = [];
  if ((filter as any).type) { where.push("type = ?"); params.push((filter as any).type); }
  const sql = `SELECT * FROM providerNodes${where.length ? ` WHERE ${where.join(" AND ")}` : ""}`;
  return db.all(sql, params).map(rowToNode);
}

export async function getProviderNodeById(id) {
  const db = await getAdapter();
  return rowToNode(db.get(`SELECT * FROM providerNodes WHERE id = ?`, [id]));
}

type FirstKey = { apiKey: string; defaultModel?: string };

/**
 * Match a lost response only while the original setup is still intact
 * @param db Active transaction
 * @param id Previously committed endpoint
 * @param node Normalized retry metadata
 * @param firstKey Optional credential submitted again by the caller
 * @return Original endpoint or null on conflicting reuse
 */
function replayCreation(db, id: string, node, firstKey?: FirstKey) {
  const existing = rowToNode(db.get("SELECT * FROM providerNodes WHERE id = ?", [id]));
  const fields = ["type", "name", "prefix", "apiType", "baseUrl"];
  if (!existing || fields.some(field => existing[field] !== node[field])) return null;
  const rows = db.all("SELECT authType, data FROM providerConnections WHERE provider = ? LIMIT 2", [id]);
  if (rows.length !== (firstKey ? 1 : 0)) return null;
  if (firstKey) {
    const saved = parseJson(rows[0].data, {});
    if (rows[0].authType !== "apikey" || saved.apiKey !== firstKey.apiKey
      || saved.defaultModel !== firstKey.defaultModel) return null;
  }
  return existing;
}

/**
 * Save an endpoint and its optional first credential atomically
 * @param data Endpoint metadata
 * @param firstKey Optional credential kept exclusively on the connection
 * @param requestId Optional unique draft identifier
 * @return Public endpoint metadata or null on conflicting reuse
 */
export async function createProviderNode(data, firstKey?: FirstKey, requestId?: string) {
  const db = await getAdapter();
  const now = new Date().toISOString();
  const node = {
    id: data.id || uuidv4(),
    type: data.type,
    name: data.name,
    prefix: data.prefix,
    apiType: data.apiType,
    baseUrl: data.baseUrl,
    createdAt: now,
    updatedAt: now,
  };
  const digest = requestId && createHash("sha256").update(requestId).digest("hex");
  let result = node;
  db.transaction(() => {
    if (digest) {
      const prior = db.get("SELECT value FROM kv WHERE scope = 'providerCreation' AND key = ?", [digest]);
      if (prior) {
        result = replayCreation(db, prior.value, node, firstKey);
        return;
      }
      db.run("INSERT INTO kv(scope, key, value) VALUES('providerCreation', ?, ?)", [digest, node.id]);
    }
    upsert(db, node);
    if (firstKey) {
      insertNewConnectionInTx(db, {
        provider: node.id,
        authType: "apikey",
        apiKey: firstKey.apiKey,
        defaultModel: firstKey.defaultModel,
        providerSpecificData: {
          prefix: node.prefix,
          apiType: node.apiType,
          baseUrl: node.baseUrl,
          nodeName: node.name,
        },
      }, "Key 1", now);
    }
  });
  return result;
}

export async function updateProviderNode(id, data) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM providerNodes WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToNode(row), ...data, updatedAt: new Date().toISOString() };
    upsert(db, merged);
    result = merged;
  });
  return result;
}

export async function deleteProviderNode(id) {
  const db = await getAdapter();
  let removed = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM providerNodes WHERE id = ?`, [id]);
    if (!row) return;
    removed = rowToNode(row);
    db.run(`DELETE FROM providerNodes WHERE id = ?`, [id]);
    db.run("DELETE FROM kv WHERE scope = 'providerCreation' AND value = ?", [id]);
    db.run(`DELETE FROM kv WHERE scope = 'customModels' AND key LIKE ?`, [`${id}|%`]);
  });
  return removed;
}
