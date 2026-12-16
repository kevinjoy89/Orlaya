import { EventEmitter } from "events";
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { getMeta, setMeta } from "../helpers/metaStore.js";
import { getPeriodMode, normalizeUsagePeriod, resolvePeriod } from "../../usagePeriod";
import { resolveProviderId } from "@/shared/constants/providers.js";
import { getUsagePricingCatalog, resolveKnownFreeUsageRate } from "./pricingRepo.js";
import { usagePricingDate } from "engine/providers/pricing.js";
import { makeUsageCostSnapshot } from "./usageCostSnapshot.js";

export function maskApiKey(key) {
  if (!key || typeof key !== "string") return null;
  const trimmed = key.trim();
  if (trimmed.length <= 12) return trimmed.charAt(0) + "***";
  // Keep the tail: keys sharing a machine-id prefix (team keys) must not collide.
  return trimmed.slice(0, 8) + "***" + trimmed.slice(-4);
}

// Fast lexicographical comparison for ISO-8601 timestamps; falls back to Date.parse for non-ISO values
function isNewerTimestamp(candidate, current) {
  if (!candidate) return false;
  if (!current) return true;
  if (
    typeof candidate === "string" &&
    typeof current === "string" &&
    candidate.length >= 10 &&
    current.length >= 10 &&
    candidate.charCodeAt(4) === 45 &&
    current.charCodeAt(4) === 45
  ) {
    return candidate > current;
  }
  return new Date(candidate).getTime() > new Date(current).getTime();
}

const PENDING_TIMEOUT_MS = 60 * 1000;
const RING_CAP = 50;
const CONN_CACHE_TTL_MS = 30 * 1000;
const SUBSCRIPTION_PROVIDERS = new Set([
  "alicode", "alicode-intl", "alitp-intl", "codebuddy-cn", "codebuddy-intl",
  "glm", "glm-cn", "kimi", "minimax", "minimax-cn", "minimax-code",
  "ollama", "ollama-search", "opencode-go", "qoder", "qoder-cn",
  "senseaudio", "sensenova", "stepfun", "volcengine-ark", "xiaomi-tokenplan",
]);

// In-memory state shared across duplicate module imports
if (!global._pendingRequests) global._pendingRequests = { byModel: {}, byAccount: {} };
if (!global._lastErrorProvider) global._lastErrorProvider = { provider: "", ts: 0 };
if (!global._statsEmitter) {
  global._statsEmitter = new EventEmitter();
  global._statsEmitter.setMaxListeners(50);
}
if (!global._pendingTimers) global._pendingTimers = {};
if (!global._pendingClients) global._pendingClients = {};
if (!global._recentRing) global._recentRing = { items: [], initialized: false };
if (!global._connectionMapCache) global._connectionMapCache = { map: {}, ts: 0 };
if (!global._statsEmitTimers) global._statsEmitTimers = { pending: null, update: null };

const pendingRequests = global._pendingRequests;
const lastErrorProvider = global._lastErrorProvider;
const pendingTimers = global._pendingTimers;
const pendingClients = global._pendingClients;
const recentRing = global._recentRing;
const connCache = global._connectionMapCache;
const statsEmitTimers = global._statsEmitTimers;

export const statsEmitter = global._statsEmitter;

function scheduleStatsEvent(event, delayMs = 150) {
  const key = event === "update" ? "update" : "pending";
  if (statsEmitTimers[key]) return;
  statsEmitTimers[key] = setTimeout(() => {
    statsEmitTimers[key] = null;
    statsEmitter.emit(event);
  }, delayMs);
  statsEmitTimers[key]?.unref?.();
}

function getLocalDateKey(timestamp) {
  const d = timestamp ? new Date(timestamp) : new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

function addToCounter(target, key, values) {
  if (!target[key]) target[key] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
  target[key].requests += values.requests || 1;
  target[key].promptTokens += values.promptTokens || 0;
  target[key].completionTokens += values.completionTokens || 0;
  target[key].cachedTokens += values.cachedTokens || 0;
  target[key].cost += values.cost || 0;
  if (values.meta) Object.assign(target[key], values.meta);
}

function aggregateEntryToDay(day, entry) {
  const promptTokens = entry.tokens?.prompt_tokens || entry.tokens?.input_tokens || 0;
  const completionTokens = entry.tokens?.completion_tokens || entry.tokens?.output_tokens || 0;
  const cachedTokens = entry.tokens?.cached_tokens || entry.tokens?.cache_read_input_tokens || 0;
  const cost = entry.cost || 0;
  const vals = { promptTokens, completionTokens, cachedTokens, cost };

  day.requests = (day.requests || 0) + 1;
  day.promptTokens = (day.promptTokens || 0) + promptTokens;
  day.completionTokens = (day.completionTokens || 0) + completionTokens;
  day.cachedTokens = (day.cachedTokens || 0) + cachedTokens;
  day.cost = (day.cost || 0) + cost;

  day.byProvider ||= {};
  day.byModel ||= {};
  day.byAccount ||= {};
  day.byApiKey ||= {};
  day.byEndpoint ||= {};

  if (entry.provider) addToCounter(day.byProvider, entry.provider, vals);

  const modelKey = entry.provider ? `${entry.model}|${entry.provider}` : entry.model;
  addToCounter(day.byModel, modelKey, { ...vals, meta: { rawModel: entry.model, provider: entry.provider } });

  if (entry.connectionId) {
    addToCounter(day.byAccount, entry.connectionId, { ...vals, meta: { rawModel: entry.model, provider: entry.provider } });
  }

  const apiKeyVal = entry.apiKey && typeof entry.apiKey === "string" ? entry.apiKey : "local-no-key";
  const akModelKey = `${apiKeyVal}|${entry.model}|${entry.provider || "unknown"}`;
  addToCounter(day.byApiKey, akModelKey, { ...vals, meta: { rawModel: entry.model, provider: entry.provider, apiKey: entry.apiKey || null } });

  const endpoint = entry.endpoint || "Unknown";
  const epKey = `${endpoint}|${entry.model}|${entry.provider || "unknown"}`;
  addToCounter(day.byEndpoint, epKey, { ...vals, meta: { endpoint, rawModel: entry.model, provider: entry.provider } });
}

function pushToRing(entry) {
  recentRing.items.push(entry);
  if (recentRing.items.length > RING_CAP) {
    recentRing.items = recentRing.items.slice(-RING_CAP);
  }
}

async function getConnectionMapCached() {
  if (Date.now() - connCache.ts < CONN_CACHE_TTL_MS) return connCache.map;
  try {
    const { getProviderConnections } = await import("./connectionsRepo.js");
    const all = await getProviderConnections();
    const map = {};
    for (const c of all) map[c.id] = c.name || c.email || c.id;
    connCache.map = map;
    connCache.ts = Date.now();
  } catch {}
  return connCache.map;
}

async function ensureRingInitialized() {
  if (recentRing.initialized) return;
  recentRing.initialized = true;
  try {
    const db = await getAdapter();
    const rows = db.all(`SELECT timestamp, provider, model, connectionId, apiKey, endpoint, cost, status, tokens FROM usageHistory ORDER BY id DESC LIMIT ?`, [RING_CAP]);
    recentRing.items = rows.reverse().map((r) => ({
      timestamp: r.timestamp, provider: r.provider, model: r.model, connectionId: r.connectionId,
      apiKey: r.apiKey, endpoint: r.endpoint, cost: r.cost, status: r.status,
      tokens: parseJson(r.tokens, {}),
    }));
  } catch {}
}

async function calculateCost(provider, model, tokens) {
  if (!tokens || !provider || !model) return 0;
  try {
    const { getPricingForModel } = await import("./pricingRepo.js");
    const pricing = await getPricingForModel(provider, model);
    if (!pricing) return 0;

    // Delegate the actual math to the single source of truth (avoids the two
    // copies drifting apart — see engine/providers/pricing.js for the
    // cache-inclusive prompt_tokens convention this assumes).
    const { calculateCostFromTokens } = await import("engine/providers/pricing.js");
    return calculateCostFromTokens(tokens, pricing);
  } catch (e) {
    console.error("Error calculating cost:", e);
    return 0;
  }
}

export function trackPendingRequest(model, provider, connectionId, started, error = false, client = "") {
  const modelKey = provider ? `${model} (${provider})` : model;
  const timerKey = `${connectionId}|${modelKey}`;

  if (!pendingRequests.byModel[modelKey]) pendingRequests.byModel[modelKey] = 0;
  pendingRequests.byModel[modelKey] = Math.max(0, pendingRequests.byModel[modelKey] + (started ? 1 : -1));
  if (pendingRequests.byModel[modelKey] === 0) delete pendingRequests.byModel[modelKey];

  if (connectionId) {
    if (!pendingRequests.byAccount[connectionId]) pendingRequests.byAccount[connectionId] = {};
    if (!pendingRequests.byAccount[connectionId][modelKey]) pendingRequests.byAccount[connectionId][modelKey] = 0;
    pendingRequests.byAccount[connectionId][modelKey] = Math.max(0, pendingRequests.byAccount[connectionId][modelKey] + (started ? 1 : -1));
    if (pendingRequests.byAccount[connectionId][modelKey] === 0) {
      delete pendingRequests.byAccount[connectionId][modelKey];
      if (Object.keys(pendingRequests.byAccount[connectionId]).length === 0) {
        delete pendingRequests.byAccount[connectionId];
      }
    }
  }

  if (started) {
    if (client) pendingClients[timerKey] = client;
    clearTimeout(pendingTimers[timerKey]);
    pendingTimers[timerKey] = setTimeout(() => {
      delete pendingTimers[timerKey];
      delete pendingClients[timerKey];
      if (pendingRequests.byModel[modelKey] > 0) pendingRequests.byModel[modelKey] = 0;
      if (connectionId && pendingRequests.byAccount[connectionId]?.[modelKey] > 0) {
        pendingRequests.byAccount[connectionId][modelKey] = 0;
      }
      scheduleStatsEvent("pending");
    }, PENDING_TIMEOUT_MS);
  } else {
    clearTimeout(pendingTimers[timerKey]);
    delete pendingTimers[timerKey];
    if (!connectionId || !pendingRequests.byAccount[connectionId]?.[modelKey]) {
      delete pendingClients[timerKey];
    }
  }

  if (!started && error && provider) {
    lastErrorProvider.provider = provider.toLowerCase();
    lastErrorProvider.ts = Date.now();
  }

  // [PENDING] console line removed; lifecycle is visible via "▶" and "📊 done" lines
  scheduleStatsEvent("pending");
}

export async function getActiveRequests() {
  const activeRequests = [];
  const connectionMap = await getConnectionMapCached();

  for (const [connectionId, models] of Object.entries(pendingRequests.byAccount)) {
    for (const [modelKey, count] of Object.entries(models)) {
      if (count > 0) {
        const accountName = connectionMap[connectionId] || `Account ${connectionId.slice(0, 8)}...`;
        const match = modelKey.match(/^(.*) \((.*)\)$/);
        activeRequests.push({
          model: match ? match[1] : modelKey,
          provider: match ? match[2] : "unknown",
          account: accountName,
          count,
          client: pendingClients[`${connectionId}|${modelKey}`] || "",
        });
      }
    }
  }

  await ensureRingInitialized();
  const seen = new Set();
  const recentRequests = [...recentRing.items]
    .sort((a, b) => new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime())
    .map((e) => {
      const t = e.tokens || {};
      return {
        timestamp: e.timestamp, model: e.model, provider: e.provider || "",
        promptTokens: t.prompt_tokens || t.input_tokens || 0,
        completionTokens: t.completion_tokens || t.output_tokens || 0,
        status: e.status || "ok",
      };
    })
    .filter((e) => {
      if (e.promptTokens === 0 && e.completionTokens === 0) return false;
      const minute = e.timestamp ? e.timestamp.slice(0, 16) : "";
      const key = `${e.model}|${e.provider}|${e.promptTokens}|${e.completionTokens}|${minute}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20);

  const errorProvider = (Date.now() - lastErrorProvider.ts < 10000) ? lastErrorProvider.provider : "";
  return { activeRequests, recentRequests, errorProvider, pending: pendingRequests };
}

export async function saveRequestUsage(entry) {
  try {
    const db = await getAdapter();

    const now = new Date().toISOString();
    if (!entry.timestamp) entry.timestamp = now;
    const live = usagePricingDate(entry.timestamp) === usagePricingDate(now);
    entry.cost = live ? await calculateCost(entry.provider, entry.model, entry.tokens) : 0;
    const catalog = await getUsagePricingCatalog(live ? [] : [entry.timestamp]);

    const tokens = entry.tokens || {};
    const promptTokens = tokens.prompt_tokens ?? tokens.input_tokens ?? 0;
    const completionTokens = tokens.completion_tokens ?? tokens.output_tokens ?? 0;
    const requestDetailId = entry.requestDetailId || null;
    const meta = entry.meta && typeof entry.meta === "object" ? { ...entry.meta } : {};
    const durationMs = Number(entry.durationMs);
    if (Number.isFinite(durationMs) && durationMs >= 0) meta.durationMs = Math.round(durationMs);

    let inserted = false;

    // All 3 writes (history insert, daily upsert, lifetime counter) in ONE transaction.
    // better-sqlite3 is sync → no JS yield mid-transaction → no race in same process.
    db.transaction(() => {
      // 去重只为一件具体的事：同一次请求被记两遍时（先没有 endpoint、后有），
      // 把 endpoint 补上，而不是多插一行。所以只在**能补全**时才合并——其余情况下
      // 合并除了丢一条记录之外什么也没做。
      //
      // 旧写法无条件按 (timestamp, provider, model, account, key, tokens) 找同款记录，
      // 于是同一毫秒内形状相同的**不同**请求会被并成一条：db-concurrent.test.js 实测
      // 100 条并行只落 1 条、50 条落 13 条。时间戳只有毫秒精度，这个键本来就区分不出
      // 「同一请求的第二次记录」与「恰好同毫秒的另一个请求」。加上 `endpoint IS NULL`
      // 之后，两条互补记录仍会合并，而两条完整记录各算各的。
      if (entry.endpoint) {
        const existing = db.get(
          `SELECT id FROM usageHistory
           WHERE endpoint IS NULL
             AND requestDetailId IS ?
             AND timestamp = ?
             AND COALESCE(provider, '') = COALESCE(?, '')
             AND COALESCE(model, '') = COALESCE(?, '')
             AND COALESCE(connectionId, '') = COALESCE(?, '')
             AND COALESCE(apiKey, '') = COALESCE(?, '')
             AND promptTokens = ?
             AND completionTokens = ?
           ORDER BY id DESC LIMIT 1`,
          [
            requestDetailId, entry.timestamp, entry.provider || null, entry.model || null,
            entry.connectionId || null, entry.apiKey || null,
            promptTokens, completionTokens,
          ]
        );

        if (existing) {
          db.run(`UPDATE usageHistory SET endpoint = ? WHERE id = ?`, [entry.endpoint, existing.id]);
          return;
        }
      }

      const provider = entry.provider || null;
      const providerId = resolveProviderId(provider);
      const model = entry.model || "";
      const connection = entry.connectionId && db.get(
        "SELECT authType FROM providerConnections WHERE id = ? AND provider = ?",
        [entry.connectionId, providerId],
      );
      const knownFree = resolveKnownFreeUsageRate(provider, model) !== null;
      const costSnapshot = makeUsageCostSnapshot(catalog, {
        provider, model, timestamp: entry.timestamp, tokens, live,
        allowChannel: knownFree || (connection?.authType === "apikey" && !SUBSCRIPTION_PROVIDERS.has(providerId)),
      });
      db.run(
        `INSERT INTO usageHistory(timestamp, provider, model, connectionId, apiKey, endpoint,
           promptTokens, completionTokens, cost, status, tokens, meta, costSnapshot, requestDetailId)
         VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          entry.timestamp, entry.provider || null, entry.model || null,
          entry.connectionId || null, entry.apiKey || null, entry.endpoint || null,
          promptTokens, completionTokens, entry.cost || 0, entry.status || "ok",
          stringifyJson(tokens), stringifyJson(meta), stringifyJson(costSnapshot), requestDetailId,
        ]
      );

      const dateKey = getLocalDateKey(entry.timestamp);
      const row = db.get(`SELECT data FROM usageDaily WHERE dateKey = ?`, [dateKey]);
      const day = row ? parseJson(row.data, {}) : {
        requests: 0, promptTokens: 0, completionTokens: 0, cost: 0,
        byProvider: {}, byModel: {}, byAccount: {}, byApiKey: {}, byEndpoint: {},
      };
      aggregateEntryToDay(day, entry);
      db.run(`INSERT INTO usageDaily(dateKey, data) VALUES(?, ?) ON CONFLICT(dateKey) DO UPDATE SET data = excluded.data`, [dateKey, stringifyJson(day)]);

      // Atomic counter increment in same transaction
      const cur = db.get(`SELECT value FROM _meta WHERE key = 'totalRequestsLifetime'`);
      const next = (cur ? parseInt(cur.value, 10) : 0) + 1;
      db.run(`INSERT INTO _meta(key, value) VALUES('totalRequestsLifetime', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`, [String(next)]);
      inserted = true;
    });

    if (inserted) {
      pushToRing(entry);
      scheduleStatsEvent("update", 250);
    }
  } catch (e) {
    console.error("Failed to save usage stats:", e);
  }
}

export async function getUsageHistory(filter = {}) {
  const db = await getAdapter();
  const conds = [];
  const params = [];

  if ((filter as any).provider) { conds.push("provider = ?"); params.push((filter as any).provider); }
  if ((filter as any).model) { conds.push("model = ?"); params.push((filter as any).model); }
  if ((filter as any).startDate) { conds.push("timestamp >= ?"); params.push(new Date((filter as any).startDate).toISOString()); }
  if ((filter as any).endDate) { conds.push("timestamp <= ?"); params.push(new Date((filter as any).endDate).toISOString()); }

  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const rows = db.all(`SELECT timestamp, provider, model, connectionId, apiKey, endpoint, cost, status, tokens FROM usageHistory ${where} ORDER BY id ASC`, params);

  return rows.map((r) => ({
    timestamp: r.timestamp, provider: r.provider, model: r.model,
    connectionId: r.connectionId, apiKeyMasked: maskApiKey(r.apiKey), endpoint: r.endpoint,
    cost: r.cost, status: r.status, tokens: parseJson(r.tokens, {}),
  }));
}

function loadDaysInRange(adapter, maxDays) {
  if (maxDays == null) {
    return adapter.all(`SELECT dateKey, data FROM usageDaily ORDER BY dateKey ASC`);
  }
  const today = new Date();
  const cutoff = new Date(today.getFullYear(), today.getMonth(), today.getDate() - maxDays + 1);
  const cutoffKey = `${cutoff.getFullYear()}-${String(cutoff.getMonth() + 1).padStart(2, "0")}-${String(cutoff.getDate()).padStart(2, "0")}`;
  return adapter.all(`SELECT dateKey, data FROM usageDaily WHERE dateKey >= ? ORDER BY dateKey ASC`, [cutoffKey]);
}

/**
 * 托盘用量聚合：一次扫描产出日/周/月/年/全部五组 token 统计
 * - "day" 与 getUsageStats("today") 同源扫 usageHistory 明细
 * - 其余周期与 getUsageStats("7d"/"all") 同源读 usageDaily 天级桶，按 dateKey 字符串比较归并
 * @return {Promise<object>} each bucket {tokens, requests, prompt, completion, cached}; tokens = prompt + completion
 */
export async function getTraySummary() {
  const db = await getAdapter();
  // 托盘与面板共用同一周期口径：自然周期为今日/本周/本月/今年，滑动窗口为过去 24 小时/7/30/365 天
  const mode = await getPeriodMode();
  const dayRange = resolvePeriod("day", mode);
  const weekRange = resolvePeriod("week", mode);
  const monthRange = resolvePeriod("month", mode);
  const yearRange = resolvePeriod("year", mode);

  const emptyBucket = () => ({ tokens: 0, requests: 0, prompt: 0, completion: 0, cached: 0, errors: 0 });
  const out = {
    day: emptyBucket(),
    week: emptyBucket(),
    month: emptyBucket(),
    year: emptyBucket(),
    all: emptyBucket(),
  };

  const dayRows = db.all(`SELECT dateKey, data FROM usageDaily ORDER BY dateKey ASC`);
  for (const dr of dayRows) {
    const day = parseJson(dr.data, {});
    const prompt = day.promptTokens || 0;
    const completion = day.completionTokens || 0;
    const cached = day.cachedTokens || 0;
    const tokens = prompt + completion;
    const requests = day.requests || 0;
    out.all.tokens += tokens;
    out.all.requests += requests;
    out.all.prompt += prompt;
    out.all.completion += completion;
    out.all.cached += cached;
    if (dr.dateKey >= weekRange.startDateKey) {
      out.week.tokens += tokens;
      out.week.requests += requests;
      out.week.prompt += prompt;
      out.week.completion += completion;
      out.week.cached += cached;
    }
    if (dr.dateKey >= monthRange.startDateKey) {
      out.month.tokens += tokens;
      out.month.requests += requests;
      out.month.prompt += prompt;
      out.month.completion += completion;
      out.month.cached += cached;
    }
    if (dr.dateKey >= yearRange.startDateKey) {
      out.year.tokens += tokens;
      out.year.requests += requests;
      out.year.prompt += prompt;
      out.year.completion += completion;
      out.year.cached += cached;
    }
  }

  // 今日走明细扫描（usageDaily 当天桶可能滞后），起始时刻按当前周期口径换算
  const rows = db.all(
    `SELECT promptTokens, completionTokens, tokens FROM usageHistory WHERE timestamp >= ?`,
    [new Date(dayRange.startMs).toISOString()],
  );
  for (const r of rows) {
    const t = parseJson(r.tokens, {}) || {};
    const prompt = t.prompt_tokens || t.input_tokens || r.promptTokens || 0;
    const completion = t.completion_tokens || t.output_tokens || r.completionTokens || 0;
    const cached = t.cached_tokens || t.cache_read_input_tokens || 0;
    out.day.prompt += prompt;
    out.day.completion += completion;
    out.day.cached += cached;
    out.day.tokens += prompt + completion;
    out.day.requests += 1;
  }

  // Failed requests are stored in requestDetails; count them with the same
  // period windows as the main-window stats so both surfaces agree.
  for (const period of ["day", "week", "month", "year", "all"] as const) {
    const range = resolvePeriod(period, mode);
    const row = range
      ? db.get(
          `SELECT COUNT(*) AS c FROM requestDetails WHERE status = 'error' AND timestamp >= ? AND timestamp <= ?`,
          [new Date(range.startMs).toISOString(), new Date(range.endMs).toISOString()],
        )
      : db.get(`SELECT COUNT(*) AS c FROM requestDetails WHERE status = 'error'`);
    out[period].errors = Number(row?.c || 0);
  }

  return out;
}

/**
 * 把 byApiKey 的桶名从「明文 key|model|provider」重建为不含凭据的形状。
 *
 * 为什么需要：写路径用**完整** key 作桶名（上游行为——只用掩码时，同前缀的 key 会
 * 被并成一桶），但 /api/usage/stats 把 stats 原样 JSON 化给前端，键里带明文就等于
 * 把客户端的网关 API key 发出去（本仓安全守卫 AUDIT-002）。
 *
 * 重建键 = keyName + 掩码 + model + provider：
 *   · 不含密钥（掩码只保留首 8 尾 4，且它本来就是对外字段）
 *   · 比「只用掩码」更不易撞桶（多了 keyName 与 model/provider）
 *   · 同一个 key 每次请求派生出同一个桶名，前端跨轮询的分组不会被拆散
 * 键形状不是对外契约：唯一消费方 UsageStats.tsx 按条目里的 keyName 分组渲染。
 *
 * @param {object} byApiKey 以 `${完整 key}|model|provider` 为桶名的统计对象
 * @return {object} 桶名已脱敏的等价对象
 */
export function redactApiKeyBuckets(byApiKey) {
  return Object.fromEntries(
    Object.entries(byApiKey || {}).map(([, v]) => [
      [
        (v as any).keyName || "unknown",
        (v as any).apiKeyMasked || "no-key",
        (v as any).rawModel || "unknown",
        (v as any).provider || "unknown",
      ].join("|"),
      v,
    ]),
  );
}

export async function getUsageStats(period = "all") {
  const db = await getAdapter();
  // 周期口径决定 week/month/year 与 day 的实际范围（自然周期或滑动窗口）
  const p = normalizeUsagePeriod(period);
  const mode = await getPeriodMode();
  const range = resolvePeriod(p, mode);

  const [{ getProviderConnections }, { getApiKeys }, { getProviderNodes }] = await Promise.all([
    import("./connectionsRepo.js"),
    import("./apiKeysRepo.js"),
    import("./nodesRepo.js"),
  ]);

  let allConnections = [];
  try { allConnections = await getProviderConnections(); } catch {}
  const connectionMap = {};
  for (const c of allConnections) connectionMap[c.id] = c.name || c.email || c.id;

  const providerNodeNameMap = {};
  try {
    const nodes = await getProviderNodes();
    for (const n of nodes) if (n.id && n.name) providerNodeNameMap[n.id] = n.name;
  } catch {}

  let allApiKeys = [];
  try { allApiKeys = await getApiKeys(); } catch {}
  const apiKeyMap = {};
  for (const k of allApiKeys) {
    if (k.key) apiKeyMap[k.key.trim()] = { name: k.name, id: k.id, createdAt: k.createdAt };
  }

  // recentRequests from live history (last 100 entries enough for 20 deduped)
  const recentRows = db.all(`SELECT timestamp, provider, model, tokens, status FROM usageHistory ORDER BY id DESC LIMIT 100`);
  const seen = new Set();
  const recentRequests = recentRows
    .map((r) => {
      const t = parseJson(r.tokens, {}) || {};
      return {
        timestamp: r.timestamp, model: r.model, provider: r.provider || "",
        promptTokens: t.prompt_tokens || t.input_tokens || 0,
        completionTokens: t.completion_tokens || t.output_tokens || 0,
        cachedTokens: t.cached_tokens || t.cache_read_input_tokens || 0,
        status: r.status || "ok",
      };
    })
    .filter((e) => {
      if (e.promptTokens === 0 && e.completionTokens === 0) return false;
      const minute = e.timestamp ? e.timestamp.slice(0, 16) : "";
      const key = `${e.model}|${e.provider}|${e.promptTokens}|${e.completionTokens}|${minute}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .slice(0, 20);

  const stats = {
    totalRequests: 0,
    errorCount: 0,
    totalPromptTokens: 0, totalCompletionTokens: 0, totalCachedTokens: 0, totalCost: 0,
    byProvider: {}, byModel: {}, byAccount: {}, byApiKey: {}, byEndpoint: {},
    last10Minutes: [],
    pending: pendingRequests,
    activeRequests: [],
    recentRequests,
    errorProvider: (Date.now() - lastErrorProvider.ts < 10000) ? lastErrorProvider.provider : "",
  };

  // 错误数按请求明细统计，与当前统计周期共用同一时间窗
  const errorRow = range
    ? db.get(
        `SELECT COUNT(*) AS c FROM requestDetails WHERE status = 'error' AND timestamp >= ? AND timestamp <= ?`,
        [new Date(range.startMs).toISOString(), new Date(range.endMs).toISOString()]
      )
    : db.get(`SELECT COUNT(*) AS c FROM requestDetails WHERE status = 'error'`);
  stats.errorCount = Number(errorRow?.c || 0);

  // Active requests
  for (const [connectionId, models] of Object.entries(pendingRequests.byAccount)) {
    for (const [modelKey, count] of Object.entries(models)) {
      if (count > 0) {
        const accountName = connectionMap[connectionId] || `Account ${connectionId.slice(0, 8)}...`;
        const match = modelKey.match(/^(.*) \((.*)\)$/);
        stats.activeRequests.push({
          model: match ? match[1] : modelKey,
          provider: match ? match[2] : "unknown",
          account: accountName, count,
        });
      }
    }
  }

  // last10Minutes — query 10min window
  const now = new Date();
  const currentMinuteStart = new Date(Math.floor(now.getTime() / 60000) * 60000);
  const tenMinutesAgo = new Date(currentMinuteStart.getTime() - 9 * 60 * 1000);
  const bucketMap = {};
  for (let i = 0; i < 10; i++) {
    const ts = currentMinuteStart.getTime() - (9 - i) * 60 * 1000;
    bucketMap[ts] = { requests: 0, promptTokens: 0, completionTokens: 0, cost: 0 };
    stats.last10Minutes.push(bucketMap[ts]);
  }
  const recent10 = db.all(
    `SELECT timestamp, promptTokens, completionTokens, cost FROM usageHistory WHERE timestamp >= ? AND timestamp <= ?`,
    [tenMinutesAgo.toISOString(), now.toISOString()]
  );
  for (const r of recent10) {
    const tt = new Date(r.timestamp).getTime();
    const minuteStart = Math.floor(tt / 60000) * 60000;
    if (bucketMap[minuteStart]) {
      bucketMap[minuteStart].requests++;
      bucketMap[minuteStart].promptTokens += r.promptTokens || 0;
      bucketMap[minuteStart].completionTokens += r.completionTokens || 0;
      bucketMap[minuteStart].cost += r.cost || 0;
    }
  }

  // 只有「日」需要扫请求明细（小时内精度），其余周期读天级桶
  const useDailySummary = p !== "day";

  if (useDailySummary) {
    // 天级桶天数 = 换算出的桶数量；「全部」取全量
    const dayRows = loadDaysInRange(db, range ? range.bucketCount : null);

    for (const dr of dayRows) {
      const dateKey = dr.dateKey;
      const day = parseJson(dr.data, {});
      stats.totalPromptTokens += day.promptTokens || 0;
      stats.totalCompletionTokens += day.completionTokens || 0;
      stats.totalCachedTokens += day.cachedTokens || 0;
      stats.totalCost += day.cost || 0;

      for (const [prov, p] of Object.entries(day.byProvider || {})) {
        if (!stats.byProvider[prov]) stats.byProvider[prov] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
        stats.byProvider[prov].requests += (p as any).requests || 0;
        stats.byProvider[prov].promptTokens += (p as any).promptTokens || 0;
        stats.byProvider[prov].completionTokens += (p as any).completionTokens || 0;
        stats.byProvider[prov].cachedTokens += (p as any).cachedTokens || 0;
        stats.byProvider[prov].cost += (p as any).cost || 0;
      }

      for (const [mk, m] of Object.entries(day.byModel || {})) {
        const rawModel = (m as any).rawModel || mk.split("|")[0];
        const provider = (m as any).provider || mk.split("|")[1] || "";
        const statsKey = provider ? `${rawModel} (${provider})` : rawModel;
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byModel[statsKey]) {
          stats.byModel[statsKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        stats.byModel[statsKey].requests += (m as any).requests || 0;
        stats.byModel[statsKey].promptTokens += (m as any).promptTokens || 0;
        stats.byModel[statsKey].completionTokens += (m as any).completionTokens || 0;
        stats.byModel[statsKey].cachedTokens += (m as any).cachedTokens || 0;
        stats.byModel[statsKey].cost += (m as any).cost || 0;
        if (dateKey > (stats.byModel[statsKey].lastUsed || "")) stats.byModel[statsKey].lastUsed = dateKey;
      }

      for (const [connId, a] of Object.entries(day.byAccount || {})) {
        const accountName = connectionMap[connId] || `Account ${connId.slice(0, 8)}...`;
        const rawModel = (a as any).rawModel || "";
        const provider = (a as any).provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const accountKey = `${rawModel} (${provider} - ${accountName})`;
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, connectionId: connId, accountName, lastUsed: dateKey };
        }
        stats.byAccount[accountKey].requests += (a as any).requests || 0;
        stats.byAccount[accountKey].promptTokens += (a as any).promptTokens || 0;
        stats.byAccount[accountKey].completionTokens += (a as any).completionTokens || 0;
        stats.byAccount[accountKey].cachedTokens += (a as any).cachedTokens || 0;
        stats.byAccount[accountKey].cost += (a as any).cost || 0;
        if (dateKey > (stats.byAccount[accountKey].lastUsed || "")) stats.byAccount[accountKey].lastUsed = dateKey;
      }

      for (const [akKey, ak] of Object.entries(day.byApiKey || {})) {
        const rawModel = (ak as any).rawModel || "";
        const provider = (ak as any).provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        const apiKeyVal = (ak as any).apiKey ? (ak as any).apiKey.trim() : null;
        const keyInfo = apiKeyVal ? apiKeyMap[apiKeyVal] : null;
        const apiKeyMasked = maskApiKey(apiKeyVal);
        const keyName = keyInfo?.name || (apiKeyVal ? (apiKeyMasked || apiKeyVal.slice(0, 8) + "...") : "Local (No API Key)");
        const apiKeyKey = apiKeyMasked || "local-no-key";
        if (!stats.byApiKey[akKey]) {
          stats.byApiKey[akKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel, provider: providerDisplayName, apiKeyMasked, keyName, apiKeyKey, lastUsed: dateKey };
        }
        stats.byApiKey[akKey].requests += (ak as any).requests || 0;
        stats.byApiKey[akKey].promptTokens += (ak as any).promptTokens || 0;
        stats.byApiKey[akKey].completionTokens += (ak as any).completionTokens || 0;
        stats.byApiKey[akKey].cachedTokens += (ak as any).cachedTokens || 0;
        stats.byApiKey[akKey].cost += (ak as any).cost || 0;
        if (dateKey > (stats.byApiKey[akKey].lastUsed || "")) stats.byApiKey[akKey].lastUsed = dateKey;
      }

      for (const [epKey, ep] of Object.entries(day.byEndpoint || {})) {
        const endpoint = (ep as any).endpoint || epKey.split("|")[0] || "Unknown";
        const rawModel = (ep as any).rawModel || "";
        const provider = (ep as any).provider || "";
        const providerDisplayName = providerNodeNameMap[provider] || provider;
        if (!stats.byEndpoint[epKey]) {
          stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel, provider: providerDisplayName, lastUsed: dateKey };
        }
        stats.byEndpoint[epKey].requests += (ep as any).requests || 0;
        stats.byEndpoint[epKey].promptTokens += (ep as any).promptTokens || 0;
        stats.byEndpoint[epKey].completionTokens += (ep as any).completionTokens || 0;
        stats.byEndpoint[epKey].cachedTokens += (ep as any).cachedTokens || 0;
        stats.byEndpoint[epKey].cost += (ep as any).cost || 0;
        if (dateKey > (stats.byEndpoint[epKey].lastUsed || "")) stats.byEndpoint[epKey].lastUsed = dateKey;
      }
    }

    // Overlay precise lastUsed timestamps from history.
    // ponytail: overlay scans only a recent window; entries older than that keep
    // day-level lastUsed from usageDaily. Upgrade to a materialized per-key
    // MAX(timestamp) table if exact old timestamps ever matter.
    const OVERLAY_WINDOW_MS = 2 * 86400000;
    const overlayCutoff = Math.max(
      range ? Date.now() - range.bucketCount * 86400000 : 0,
      Date.now() - OVERLAY_WINDOW_MS
    );
    const histRows = db.all(
      `SELECT timestamp, provider, model, connectionId, apiKey, endpoint FROM usageHistory WHERE timestamp >= ?`,
      [new Date(overlayCutoff).toISOString()]
    );
    for (const e of histRows) {
      const ts = e.timestamp;
      const modelKey = e.provider ? `${e.model} (${e.provider})` : e.model;
      if (stats.byModel[modelKey] && isNewerTimestamp(ts, stats.byModel[modelKey].lastUsed)) stats.byModel[modelKey].lastUsed = ts;

      if (e.connectionId) {
        const accountName = connectionMap[e.connectionId] || `Account ${e.connectionId.slice(0, 8)}...`;
        const accountKey = `${e.model} (${e.provider} - ${accountName})`;
        if (stats.byAccount[accountKey] && isNewerTimestamp(ts, stats.byAccount[accountKey].lastUsed)) stats.byAccount[accountKey].lastUsed = ts;
      }

      const apiKeyKey = (e.apiKey && typeof e.apiKey === "string")
        ? `${e.apiKey}|${e.model}|${e.provider || "unknown"}`
        : "local-no-key";
      if (stats.byApiKey[apiKeyKey] && isNewerTimestamp(ts, stats.byApiKey[apiKeyKey].lastUsed)) stats.byApiKey[apiKeyKey].lastUsed = ts;

      const endpoint = e.endpoint || "Unknown";
      const endpointKey = `${endpoint}|${e.model}|${e.provider || "unknown"}`;
      if (stats.byEndpoint[endpointKey] && isNewerTimestamp(ts, stats.byEndpoint[endpointKey].lastUsed)) stats.byEndpoint[endpointKey].lastUsed = ts;
    }
  } else {
    // day：扫请求明细（自然周期从今日 0 点起，滑动窗口从 24 小时前起）
    const cutoff = new Date(range.startMs).toISOString();
    const filtered = db.all(
      `SELECT timestamp, provider, model, connectionId, apiKey, endpoint, promptTokens, completionTokens, cost, tokens FROM usageHistory WHERE timestamp >= ?`,
      [cutoff]
    );

    for (const r of filtered) {
      // Skip JSON.parse when integer columns are present and no cache token keys exist
      const hasCachedKey = typeof r.tokens === "string" && r.tokens.includes("cache");
      const needJson = hasCachedKey || (!r.promptTokens && !r.completionTokens && r.tokens);
      const tokens = needJson ? (parseJson(r.tokens, {}) || {}) : {};
      const promptTokens = tokens.prompt_tokens || tokens.input_tokens || r.promptTokens || 0;
      const completionTokens = tokens.completion_tokens || tokens.output_tokens || r.completionTokens || 0;
      const cachedTokens = tokens.cached_tokens || tokens.cache_read_input_tokens || 0;
      const entryCost = r.cost || 0;
      const providerDisplayName = providerNodeNameMap[r.provider] || r.provider;

      stats.totalPromptTokens += promptTokens;
      stats.totalCompletionTokens += completionTokens;
      stats.totalCachedTokens += cachedTokens;
      stats.totalCost += entryCost;

      if (!stats.byProvider[r.provider]) stats.byProvider[r.provider] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0 };
      stats.byProvider[r.provider].requests++;
      stats.byProvider[r.provider].promptTokens += promptTokens;
      stats.byProvider[r.provider].completionTokens += completionTokens;
      stats.byProvider[r.provider].cachedTokens += cachedTokens;
      stats.byProvider[r.provider].cost += entryCost;

      const modelKey = r.provider ? `${r.model} (${r.provider})` : r.model;
      if (!stats.byModel[modelKey]) {
        stats.byModel[modelKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, lastUsed: r.timestamp };
      }
      stats.byModel[modelKey].requests++;
      stats.byModel[modelKey].promptTokens += promptTokens;
      stats.byModel[modelKey].completionTokens += completionTokens;
      stats.byModel[modelKey].cachedTokens += cachedTokens;
      stats.byModel[modelKey].cost += entryCost;
      if (isNewerTimestamp(r.timestamp, stats.byModel[modelKey].lastUsed)) stats.byModel[modelKey].lastUsed = r.timestamp;

      if (r.connectionId) {
        const accountName = connectionMap[r.connectionId] || `Account ${r.connectionId.slice(0, 8)}...`;
        const accountKey = `${r.model} (${r.provider} - ${accountName})`;
        if (!stats.byAccount[accountKey]) {
          stats.byAccount[accountKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, connectionId: r.connectionId, accountName, lastUsed: r.timestamp };
        }
        stats.byAccount[accountKey].requests++;
        stats.byAccount[accountKey].promptTokens += promptTokens;
        stats.byAccount[accountKey].completionTokens += completionTokens;
        stats.byAccount[accountKey].cachedTokens += cachedTokens;
        stats.byAccount[accountKey].cost += entryCost;
        if (isNewerTimestamp(r.timestamp, stats.byAccount[accountKey].lastUsed)) stats.byAccount[accountKey].lastUsed = r.timestamp;
      }

      if (r.apiKey && typeof r.apiKey === "string") {
        const apiKeyVal = r.apiKey.trim();
        const keyInfo = apiKeyMap[apiKeyVal];
        const apiKeyMasked = maskApiKey(apiKeyVal);
        const keyName = keyInfo?.name || apiKeyMasked || r.apiKey.slice(0, 8) + "...";
        // Key by the FULL api key (same as the daily rollup + lastUsed overlay)
        // — masking here collided all keys sharing a prefix into one bucket.
        const akKey = `${r.apiKey}|${r.model}|${r.provider || "unknown"}`;
        if (!stats.byApiKey[akKey]) {
          stats.byApiKey[akKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, apiKeyMasked, keyName, apiKeyKey: apiKeyMasked, lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey[akKey];
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens; ake.cachedTokens += cachedTokens; ake.cost += entryCost;
        if (isNewerTimestamp(r.timestamp, ake.lastUsed)) ake.lastUsed = r.timestamp;
      } else {
        if (!stats.byApiKey["local-no-key"]) {
          stats.byApiKey["local-no-key"] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, rawModel: r.model, provider: providerDisplayName, apiKeyMasked: null, keyName: "Local (No API Key)", apiKeyKey: "local-no-key", lastUsed: r.timestamp };
        }
        const ake = stats.byApiKey["local-no-key"];
        ake.requests++; ake.promptTokens += promptTokens; ake.completionTokens += completionTokens; ake.cachedTokens += cachedTokens; ake.cost += entryCost;
        if (isNewerTimestamp(r.timestamp, ake.lastUsed)) ake.lastUsed = r.timestamp;
      }

      const endpoint = r.endpoint || "Unknown";
      const epKey = `${endpoint}|${r.model}|${r.provider || "unknown"}`;
      if (!stats.byEndpoint[epKey]) {
        stats.byEndpoint[epKey] = { requests: 0, promptTokens: 0, completionTokens: 0, cachedTokens: 0, cost: 0, endpoint, rawModel: r.model, provider: providerDisplayName, lastUsed: r.timestamp };
      }
      const epe = stats.byEndpoint[epKey];
      epe.requests++; epe.promptTokens += promptTokens; epe.completionTokens += completionTokens; epe.cachedTokens += cachedTokens; epe.cost += entryCost;
      if (isNewerTimestamp(r.timestamp, epe.lastUsed)) epe.lastUsed = r.timestamp;
    }
  }

  stats.totalRequests = Number(Object.values(stats.byProvider as any).reduce((sum: number, p: any) => sum + (p.requests || 0), 0));

  stats.byApiKey = redactApiKeyBuckets(stats.byApiKey);

  return stats;
}

export async function getChartData(period = "day") {
  const db = await getAdapter();
  // 周期口径决定实际起止时间与桶数量
  const p = normalizeUsagePeriod(period);
  const mode = await getPeriodMode();
  const range = resolvePeriod(p, mode);
  const now = Date.now();

  // 「日」：24 小时桶（自然周期从今日 0 点起，滑动窗口从 24 小时前起）
  if (p === "day") {
    const bucketCount = 24;
    const bucketMs = 3600000;
    const startTime = range.startMs;
    // 自然周期的未来小时留空桶；滑动窗口只统计到当前时刻
    const endTime = mode === "rolling" ? now : startTime + bucketCount * bucketMs;
    const hourLabel = (ts) => new Date(ts).toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
    const buckets = Array.from({ length: bucketCount }, (_, i) => ({ label: hourLabel(startTime + i * bucketMs), tokens: 0, cost: 0, requests: 0 }));

    const rows = db.all(
      `SELECT timestamp, promptTokens, completionTokens, cost FROM usageHistory WHERE timestamp >= ?`,
      [new Date(startTime).toISOString()]
    );
    for (const r of rows) {
      const t = new Date(r.timestamp).getTime();
      if (t < startTime || t > endTime) continue;
      const idx = Math.floor((t - startTime) / bucketMs);
      if (idx >= 0 && idx < bucketCount) {
        buckets[idx].tokens += (r.promptTokens || 0) + (r.completionTokens || 0);
        buckets[idx].cost += r.cost || 0;
        buckets[idx].requests += 1;
      }
    }
    return buckets;
  }

  const labelFn = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });

  if (p === "all") {
    const dayRows = loadDaysInRange(db, null);
    if (!dayRows.length) return [];
    const dayMap = {};
    for (const r of dayRows) dayMap[r.dateKey] = parseJson(r.data, {});

    const earliest = new Date(dayRows[0].dateKey + "T00:00:00");
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const diffDays = Math.max(1, Math.round((today.getTime() - earliest.getTime()) / 86400000) + 1);

    return Array.from({ length: diffDays }, (_, i) => {
      const d = new Date(earliest);
      d.setDate(d.getDate() + i);
      const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
      const dayData = dayMap[dateKey];
      return {
        label: labelFn(d),
        tokens: dayData ? (dayData.promptTokens || 0) + (dayData.completionTokens || 0) : 0,
        cost: dayData ? (dayData.cost || 0) : 0,
        requests: dayData ? (dayData.requests || 0) : 0,
      };
    });
  }

  const bucketCount = range.bucketCount;
  // 从周期起始日逐天出桶（自然周期到本周一/本月 1 日/今年 1 月 1 日，滑动窗口为最近 N 天）
  const start = new Date(range.startMs);

  // Build map of dateKey → day data
  const dayRows = loadDaysInRange(db, bucketCount);
  const dayMap = {};
  for (const r of dayRows) dayMap[r.dateKey] = parseJson(r.data, {});

  return Array.from({ length: bucketCount }, (_, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    const dateKey = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const dayData = dayMap[dateKey];
    return {
      label: labelFn(d),
      tokens: dayData ? (dayData.promptTokens || 0) + (dayData.completionTokens || 0) : 0,
      cost: dayData ? (dayData.cost || 0) : 0,
      requests: dayData ? (dayData.requests || 0) : 0,
    };
  });
}

function formatLogDate(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getDate())}-${pad(date.getMonth() + 1)}-${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// No-op: request log is now derived from usageHistory table on read.
export async function appendRequestLog(payload?: any) {}

export async function getRecentLogs(limit = 200) {
  try {
    const db = await getAdapter();
    const rows = db.all(
      `SELECT timestamp, provider, model, connectionId, promptTokens, completionTokens, status, tokens FROM usageHistory ORDER BY id DESC LIMIT ?`,
      [limit],
    );
    if (!rows.length) return [];

    const connMap = {};
    try {
      const { getProviderConnections } = await import("./connectionsRepo.js");
      const connections = await getProviderConnections();
      for (const c of connections) connMap[c.id] = c.name || c.email || "";
    } catch {}

    return rows.map((r) => {
      const ts = formatLogDate(new Date(r.timestamp));
      const p = r.provider?.toUpperCase() || "-";
      const m = r.model || "-";
      const account = connMap[r.connectionId] || (r.connectionId ? r.connectionId.slice(0, 8) : "-");
      const tk = r.tokens ? parseJson(r.tokens, {}) : {};
      const sent = r.promptTokens ?? tk.prompt_tokens ?? "-";
      const received = r.completionTokens ?? tk.completion_tokens ?? "-";
      return `${ts} | ${m} | ${p} | ${account} | ${sent} | ${received} | ${r.status || "-"}`;
    });
  } catch (e) {
    console.error("[usageRepo] getRecentLogs failed:", e.message);
    return [];
  }
}
