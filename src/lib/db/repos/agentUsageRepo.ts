// 本机 Agent 用量事件仓库：壳侧采集器上报事件的入库、计价、转发对账与聚合。
// 对应 OpenSpec change: local-agent-usage-collection（agent-usage-ingest 能力）。
import { getAdapter } from "../driver.js";
import { parseJson, stringifyJson } from "../helpers/jsonCol.js";
import { getPeriodMode, resolvePeriod } from "../../usagePeriod";
import { usagePricingDate } from "engine/providers/pricing";
import { getUsagePricingCatalog } from "./pricingRepo.js";
import { makeUsageCostSnapshot, recalculateUsageCostSnapshot, type UsageCostSnapshot } from "./usageCostSnapshot.js";

// 事件级对账的时间窗（毫秒）：同机同时钟，±5s 足以覆盖写盘延迟。
// 缺少 tool 标注时只剩 model + token 两个维度，窗口收窄到 ±2s
const RECONCILE_WINDOW_MS = 5000;
const RECONCILE_WINDOW_NO_TOOL_MS = 2000;
// 保留期（天）：与 ADR-0012 一致，超期事件自动清理。
export const RETENTION_DAYS = 750;

// Local input excludes cache counts, while the stored pricing shape includes them
// Local thinking tokens are already part of outputTokens
export function toPricingTokens(tokens) {
  if (![tokens.inputTokens, tokens.outputTokens, tokens.cacheCreationTokens,
    tokens.cacheReadTokens, tokens.thinkingTokens].some((count) =>
    typeof count === "number" && Number.isFinite(count) && count >= 0,
  )) return {};

  const input = tokens.inputTokens || 0;
  const output = tokens.outputTokens || 0;
  const cacheCreation = tokens.cacheCreationTokens || 0;
  const cacheRead = tokens.cacheReadTokens || 0;
  return {
    prompt_tokens: input + cacheCreation + cacheRead,
    completion_tokens: output,
    cached_tokens: cacheRead,
    cache_creation_input_tokens: cacheCreation,
    reasoning_tokens: tokens.thinkingTokens || 0,
  };
}

/**
 * 在转发明细中做事件级对账点查：工具+模型+prompt/completion tokens 相等+±5s
 * 时间窗，且未被其他事件消耗。命中则该事件标注为经 Orlaya，并一对一消耗该
 * 转发记录（消耗标记记在事件侧 matchedUhId，不回写转发数字）。
 * @param {object} adapter 数据库适配器
 * @param {object} ev 标准化事件
 * @returns {number|null} 命中的 usageHistory.id，未命中返回 null
 */
/**
 * 在转发明细里点查一条可认领的转发记录
 * @param {object} adapter 数据库适配器
 * @param {object} ev 标准化事件
 * @param {number} promptTokens cache-inclusive 的输入 token
 * @param {string} lo 时间窗下界（ISO）
 * @param {string} hi 时间窗上界（ISO）
 * @param {boolean} requireTool true 时只匹配带相同 tool 标注的行；false 时只匹配无 tool 标注的行
 * @returns {number|null} 命中行 id
 */
function reconcileQuery(adapter, ev, promptTokens, lo, hi, requireTool) {
  const model = ev.model || "";
  // meta 为 JSON 文本列；json_extract 提取来源工具名（detectClientTool 写入）
  const toolClause = requireTool
    ? "json_extract(uh.meta, '$.tool') = ?"
    : "json_extract(uh.meta, '$.tool') IS NULL";
  const params = requireTool
    ? [ev.tool, model, model, model, promptTokens, ev.outputTokens || 0, lo, hi]
    : [model, model, model, promptTokens, ev.outputTokens || 0, lo, hi];
  const rows = adapter.all(
    `SELECT uh.id FROM usageHistory uh
     WHERE uh.id NOT IN (SELECT matchedUhId FROM agent_usage_events WHERE matchedUhId IS NOT NULL)
       AND ${toolClause}
       AND (
         uh.model = ?
         OR json_extract(uh.meta, '$.requestedModel') = ?
         OR substr(json_extract(uh.meta, '$.requestedModel'),
                   instr(json_extract(uh.meta, '$.requestedModel'), '/') + 1) = ?
       )
       AND uh.promptTokens = ?
       AND uh.completionTokens = ?
       AND uh.timestamp >= ? AND uh.timestamp <= ?
     LIMIT 1`,
    params,
  );
  return rows && rows.length ? rows[0].id : null;
}

/**
 * 在转发明细中做事件级对账点查：工具+模型+prompt/completion tokens 相等+±5s
 * 时间窗，且未被其他事件消耗。命中则该事件标注为经 Orlaya，并一对一消耗该
 * 转发记录（消耗标记记在事件侧 matchedUhId，不回写转发数字）。
 *
 * 两段式：先按 tool 精确匹配；未命中再对「没有 tool 标注」的转发记录做宽松匹配。
 * 后者是因为 detectClientTool 只识别一小批客户端，其余工具的 meta.tool 恒为空，
 * 而带外键的精确比对会因此永远落空（历史上该列 viaGateway 一直是 0）。
 * @param {object} adapter 数据库适配器
 * @param {object} ev 标准化事件
 * @returns {number|null} 命中的 usageHistory.id，未命中返回 null
 */
function reconcileEvent(adapter, ev) {
  const t = new Date(ev.timestamp).getTime();
  if (!Number.isFinite(t)) return null;
  // usageHistory.promptTokens is cache-INCLUSIVE (cached and cache_creation are
  // subsets of it, see usageTracking.js), while an event's inputTokens is
  // cache-EXCLUSIVE. Comparing them raw means every call with cache traffic can
  // never match, so rebuild the inclusive figure exactly like toPricingTokens.
  const promptTokens = (ev.inputTokens || 0) + (ev.cacheCreationTokens || 0) + (ev.cacheReadTokens || 0);
  const iso = (ms) => new Date(ms).toISOString();

  const exact = reconcileQuery(
    adapter, ev, promptTokens,
    iso(t - RECONCILE_WINDOW_MS), iso(t + RECONCILE_WINDOW_MS), true,
  );
  if (exact !== null) return exact;

  return reconcileQuery(
    adapter, ev, promptTokens,
    iso(t - RECONCILE_WINDOW_NO_TOOL_MS), iso(t + RECONCILE_WINDOW_NO_TOOL_MS), false,
  );
}

/**
 * 计算事件的内容指纹：同一笔计费调用无论被复制到几个会话，指纹都相同
 *
 * dedupeKey 由各适配器自行构造（多为 `sessionId#seq`），只能拦住「同一会话内
 * 同一条记录」的重复上报；工具把父会话历史重放到 fork 时，会话 id 变了、
 * 指纹不变，所以需要这一层兜底。
 * @param {object} ev 标准化事件
 * @returns {string} 内容指纹
 */
/**
 * 从 dedupeKey 里取出稳定序号（`sessionId#seq` 的 seq 段；无 `#` 时为空串）
 *
 * fork 重放会保留同一个 seq，所以把 seq 纳入指纹既不影响重放去重，又能把
 *「同秒同 token 数的两次真实调用」区分开；sessionId 不能进指纹，否则重放会因
 * 换了会话 id 而漏判。
 * @param {string|undefined} dedupeKey 事件去重键
 * @returns {string} 序号段
 */
function contentSeq(dedupeKey) {
  if (typeof dedupeKey !== "string") return "";
  const idx = dedupeKey.indexOf("#");
  return idx >= 0 ? dedupeKey.slice(idx + 1) : "";
}

function contentKeyOf(ev) {
  return [
    ev.tool || "",
    ev.timestamp || "",
    ev.model || "",
    ev.projectPath || "",
    contentSeq(ev.dedupeKey),
    ev.inputTokens || 0,
    ev.outputTokens || 0,
    ev.cacheCreationTokens || 0,
    ev.cacheReadTokens || 0,
    ev.thinkingTokens || 0,
  ].join("|");
}

/**
 * 批量入库本机 Agent 用量事件：幂等（dedupeKey 唯一，重复事件照常确认）、
 * 计价存列、事件级转发对账。聚合读取不回写转发侧数字（design D3）。
 *
 * 双重去重：dedupeKey 拦同会话重报，contentKey 拦「同一笔调用被复制到别的会话」
 * （dsh 匿名 fork、pi 的 forks/ 都会重放父会话历史）。
 * @param {Array<object>} events 标准化事件数组
 *   {dedupeKey, tool, model, timestamp, inputTokens, outputTokens,
 *    cacheCreationTokens, cacheReadTokens, thinkingTokens, sessionId, projectPath}
 * @returns {Promise<{accepted:number, deduped:number}>} 入库与去重条数（合计恒等于批次大小，供壳推进游标）
 */
export async function ingestAgentUsageEvents(events) {
  if (!Array.isArray(events) || !events.length) {
    return { accepted: 0, deduped: 0 };
  }
  const adapter = await getAdapter();
  const timestamps = new Set<string>();
  for (const ev of events) if (ev?.timestamp) timestamps.add(ev.timestamp);
  const catalog = await getUsagePricingCatalog([...timestamps]);
  const today = new Date().toISOString().slice(0, 10);

  // 整批单事务：批量首扫可达十万条，逐条 autocommit 会把 fsync 放大同样倍数
  adapter.run("BEGIN IMMEDIATE");
  try {
    let accepted = 0;
    let deduped = 0;
    for (const ev of events) {
      if (!ev || !ev.dedupeKey || !ev.tool || !ev.timestamp) {
        // 缺关键字段的事件丢弃但计入去重（确认推进，避免坏数据卡游标）
        deduped += 1;
        continue;
      }
      const exists = adapter.all(
        `SELECT id, tool, model, timestamp, projectPath, sessionId, inputTokens, outputTokens,
                cacheCreationTokens, cacheReadTokens, thinkingTokens, cost, costSnapshot
         FROM agent_usage_events WHERE dedupeKey = ?`,
        [ev.dedupeKey],
      );
      if (exists && exists.length) {
        const previous = exists[0];
        const stages = ["inputTokens", "outputTokens", "cacheCreationTokens", "cacheReadTokens"];
        const values = stages.map((key) => ev[key] ?? 0);
        const thinking = ev.thinkingTokens ?? 0;
        const valid = [...values, thinking].every((value) =>
          Number.isSafeInteger(value) && value >= 0,
        );
        const before = stages.reduce((sum, key) => sum + (previous[key] || 0), 0);
        const after = values.reduce((sum, value) => sum + value, 0);
        if (!valid || !Number.isSafeInteger(after) || after <= before || previous.tool !== ev.tool ||
            (previous.model && ev.model && previous.model !== ev.model)) {
          deduped += 1;
          continue;
        }
        const updatedEvent = {
          ...ev,
          model: previous.model || ev.model || "",
          timestamp: previous.timestamp,
          projectPath: previous.projectPath,
          sessionId: previous.sessionId,
        };
        const contentKey = contentKeyOf(updatedEvent);
        const collision = adapter.all(
          "SELECT id FROM agent_usage_events WHERE contentKey = ? AND id <> ?",
          [contentKey, previous.id],
        );
        if (collision && collision.length) {
          deduped += 1;
          continue;
        }
        const tokens = toPricingTokens(updatedEvent);
        const saved: UsageCostSnapshot | null = parseJson(previous.costSnapshot);
        const snapshot = saved
          ? recalculateUsageCostSnapshot(saved, tokens)
          : makeUsageCostSnapshot(catalog, {
            model: updatedEvent.model, timestamp: updatedEvent.timestamp, tokens,
            live: usagePricingDate(updatedEvent.timestamp) === today,
          });
        if (!saved) snapshot.legacy = true;
        const cost = !snapshot.legacy && snapshot.reference?.rate.currency === "USD"
          ? snapshot.reference.amount : previous.cost || 0;
        adapter.run(
          `UPDATE agent_usage_events SET model=?, inputTokens=?, outputTokens=?,
             cacheCreationTokens=?, cacheReadTokens=?, thinkingTokens=?, cost=?, contentKey=?,
             costSnapshot=?,
             viaGateway=0, matchedUhId=NULL WHERE id=?`,
          [updatedEvent.model, ...values, thinking, cost, contentKey,
            saved || snapshot.reference || snapshot.channel ? stringifyJson(snapshot) : null, previous.id],
        );
        const matchedUhId = reconcileEvent(adapter, updatedEvent);
        if (matchedUhId != null) {
          adapter.run("UPDATE agent_usage_events SET viaGateway=1, matchedUhId=? WHERE id=?", [matchedUhId, previous.id]);
        }
        accepted += 1;
        continue;
      }

      // 内容指纹兜底：fork 重放的事件换了会话 id、dedupeKey 也就变了，
      // 只有指纹相同，这里拦下第二次写入
      const contentKey = contentKeyOf(ev);
      const sameContent = adapter.all(
        "SELECT id FROM agent_usage_events WHERE contentKey = ?",
        [contentKey],
      );
      if (sameContent && sameContent.length) {
        deduped += 1;
        continue;
      }

      const model = ev.model || "";
      const snapshot = makeUsageCostSnapshot(catalog, { model, timestamp: ev.timestamp, tokens: toPricingTokens(ev),
        live: usagePricingDate(ev.timestamp) === today });
      const cost = snapshot.reference?.rate.currency === "USD" ? snapshot.reference.amount : 0;
      const date = new Date(ev.timestamp);
      const dateKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
      const matchedUhId = reconcileEvent(adapter, ev);

      const inserted = adapter.run(
        `INSERT OR IGNORE INTO agent_usage_events
         (dedupeKey, tool, model, timestamp, dateKey, inputTokens, outputTokens,
          cacheCreationTokens, cacheReadTokens, thinkingTokens, cost, costSnapshot,
          sessionId, projectPath, viaGateway, matchedUhId, createdAt, contentKey)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [
          ev.dedupeKey,
          ev.tool,
          model,
          ev.timestamp,
          dateKey,
          ev.inputTokens || 0,
          ev.outputTokens || 0,
          ev.cacheCreationTokens || 0,
          ev.cacheReadTokens || 0,
          ev.thinkingTokens || 0,
          cost,
          stringifyJson(snapshot),
          ev.sessionId || null,
          ev.projectPath || null,
          matchedUhId != null ? 1 : 0,
          matchedUhId,
          new Date().toISOString(),
          contentKey,
        ],
      );
      // 同批次内可能出现内容相同的事件：预先的 SELECT 只查库，看不到还没提交的
      // 兄弟行，真正拦住它的是唯一索引。用受影响行数判定，别按「尝试了就成功」计数
      if (inserted && inserted.changes > 0) {
        accepted += 1;
      } else {
        deduped += 1;
      }
    }
    adapter.run("COMMIT");
    return { accepted, deduped };
  } catch (error) {
    adapter.run("ROLLBACK");
    throw error;
  }
}

/**
 * 按本地小时分桶：日视图的图表口径
 *
 * timestamp 列存 UTC ISO 字符串，本地时区换算只能交给 Date，所以取原始行在 JS 侧分桶，
 * 而不是用 SQL 的 strftime + localtime（sql.js 纯 JS 回退下该修饰符不可靠）
 * @param {object} adapter 数据库适配器
 * @param {string} whereSql WHERE 子句（含前导空格，可能为空串）
 * @param {Array} params SQL 参数
 * @param {number} bucketCount 桶数量（日视图固定 24）
 * @returns {Array<{key:string, requests:number, tokens:number, cost:number}>} 按小时升序的桶，无数据的小时补 0
 */
function hourlyBuckets(adapter, whereSql, params, bucketCount) {
  const rows = adapter.all(
    `SELECT timestamp, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, cost
     FROM agent_usage_events ${whereSql}`,
    params,
  );
  // 先铺满全部桶再填数：折线图需要连续时间序列，缺格会让曲线断在空档处
  const slots = new Map();
  for (let h = 0; h < bucketCount; h += 1) {
    const key = String(h).padStart(2, "0");
    slots.set(key, { key, requests: 0, tokens: 0, cost: 0 });
  }
  for (const row of rows) {
    const at = new Date(row.timestamp);
    if (Number.isNaN(at.getTime())) continue;
    const slot = slots.get(String(at.getHours()).padStart(2, "0"));
    if (!slot) continue;
    slot.requests += 1;
    slot.tokens +=
      (row.inputTokens || 0) +
      (row.outputTokens || 0) +
      (row.cacheReadTokens || 0) +
      (row.cacheCreationTokens || 0);
    slot.cost += row.cost || 0;
  }
  return Array.from(slots.values());
}

/**
 * 按本地日分桶：跨天视图的图表口径
 * @param {object} adapter 数据库适配器
 * @param {string} whereSql WHERE 子句（含前导空格，可能为空串）
 * @param {Array} params SQL 参数
 * @returns {Array<{key:string, requests:number, tokens:number, cost:number}>} 按日期升序的桶
 */
function dailyBuckets(adapter, whereSql, params) {
  return adapter.all(
    `SELECT dateKey AS key,
       COUNT(*) AS requests,
       SUM(inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens) AS tokens,
       SUM(cost) AS cost
     FROM agent_usage_events ${whereSql}
     GROUP BY dateKey ORDER BY dateKey ASC`,
    params,
  );
}

/**
 * 查询本机 Agent 用量聚合：三口径（直连/经 Orlaya/合计）+ 各维度分组。
 * 全部实时 GROUP BY（design D3）。
 * @param {{startDate?:string, endDate?:string, bucketKind?:"hour"|"day", bucketCount?:number}} filter 可选时间窗（ISO）与图表分桶口径
 * @returns {Promise<object>} 三口径、图表分桶与各维度聚合
 */
export async function getAgentUsageSummary(filter = {}) {
  const adapter = await getAdapter();
  const where = [];
  const params = [];
  if ((filter as any).startDate) {
    where.push("timestamp >= ?");
    params.push((filter as any).startDate);
  }
  if ((filter as any).endDate) {
    where.push("timestamp <= ?");
    params.push((filter as any).endDate);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

  // 缓存率分项：cacheRead 为命中读取，input + cacheCreation 为未命中部分
  // 分母取输入侧三类之和（不含 output），与 Anthropic/OpenAI 账单口径一致
  const totals = adapter.all(
    `SELECT
       COALESCE(SUM(CASE WHEN viaGateway = 0 THEN 1 ELSE 0 END), 0) AS directRequests,
       COALESCE(SUM(CASE WHEN viaGateway = 0 THEN inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens ELSE 0 END), 0) AS directTokens,
       COALESCE(SUM(CASE WHEN viaGateway = 0 THEN cost ELSE 0 END), 0) AS directCost,
       COALESCE(SUM(CASE WHEN viaGateway = 0 THEN cacheReadTokens ELSE 0 END), 0) AS directCacheRead,
       COALESCE(SUM(CASE WHEN viaGateway = 0 THEN inputTokens + cacheCreationTokens ELSE 0 END), 0) AS directCacheMiss,
       COALESCE(SUM(CASE WHEN viaGateway = 0 THEN inputTokens + cacheCreationTokens + cacheReadTokens ELSE 0 END), 0) AS directPrompt,
       COALESCE(SUM(CASE WHEN viaGateway = 0 THEN outputTokens ELSE 0 END), 0) AS directCompletion,
       COALESCE(SUM(CASE WHEN viaGateway = 1 THEN 1 ELSE 0 END), 0) viaRequests,
       COALESCE(SUM(CASE WHEN viaGateway = 1 THEN inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens ELSE 0 END), 0) AS viaTokens,
       COALESCE(SUM(CASE WHEN viaGateway = 1 THEN cost ELSE 0 END), 0) AS viaCost,
       COALESCE(SUM(CASE WHEN viaGateway = 1 THEN cacheReadTokens ELSE 0 END), 0) AS viaCacheRead,
       COALESCE(SUM(CASE WHEN viaGateway = 1 THEN inputTokens + cacheCreationTokens ELSE 0 END), 0) AS viaCacheMiss,
       COALESCE(SUM(CASE WHEN viaGateway = 1 THEN inputTokens + cacheCreationTokens + cacheReadTokens ELSE 0 END), 0) AS viaPrompt,
       COALESCE(SUM(CASE WHEN viaGateway = 1 THEN outputTokens ELSE 0 END), 0) AS viaCompletion
     FROM agent_usage_events ${whereSql}`,
    params,
  );
  const t = totals[0] || {};

  const group = (dim) =>
    adapter.all(
      `SELECT ${dim} AS key,
         COUNT(*) AS requests,
         SUM(inputTokens + outputTokens + cacheReadTokens + cacheCreationTokens) AS tokens,
         SUM(cost) AS cost
       FROM agent_usage_events ${whereSql}
       GROUP BY ${dim} ORDER BY tokens DESC`,
      params,
    );

  // 图表分桶：日视图按小时（24 格），跨天视图按日。口径由 usagePeriod 的
  // bucketKind/bucketCount 决定，避免前端各自判断周期
  const bucketKind = (filter as any).bucketKind === "hour" ? "hour" : "day";
  const buckets =
    bucketKind === "hour"
      ? hourlyBuckets(adapter, whereSql, params, (filter as any).bucketCount || 24)
      : dailyBuckets(adapter, whereSql, params);

  return {
    direct: {
      requests: t.directRequests || 0,
      tokens: t.directTokens || 0,
      cost: t.directCost || 0,
      cacheRead: t.directCacheRead || 0,
      cacheMiss: t.directCacheMiss || 0,
      prompt: t.directPrompt || 0,
      completion: t.directCompletion || 0,
    },
    // Domain name: viaGateway. The physical column stays `viaGateway`
    // (pre-rename schema); only this mapping layer translates.
    viaGateway: {
      requests: t.viaRequests || 0,
      tokens: t.viaTokens || 0,
      cost: t.viaCost || 0,
      cacheRead: t.viaCacheRead || 0,
      cacheMiss: t.viaCacheMiss || 0,
      prompt: t.viaPrompt || 0,
      completion: t.viaCompletion || 0,
    },
    total: {
      requests: (t.directRequests || 0) + (t.viaRequests || 0),
      tokens: (t.directTokens || 0) + (t.viaTokens || 0),
      cost: (t.directCost || 0) + (t.viaCost || 0),
      cacheRead: (t.directCacheRead || 0) + (t.viaCacheRead || 0),
      cacheMiss: (t.directCacheMiss || 0) + (t.viaCacheMiss || 0),
      prompt: (t.directPrompt || 0) + (t.viaPrompt || 0),
      completion: (t.directCompletion || 0) + (t.viaCompletion || 0),
    },
    buckets,
    byTool: group("tool"),
    byModel: group("model"),
    bySession: group("sessionId"),
    byProject: group("projectPath"),
  };
}

/**
 * 托盘用量聚合：一次扫描产出日/周/月/年/全部五组统计
 *
 * 返回形状与 Orlaya 侧的 getTraySummary 完全同构，壳侧只按数据源换 URL 即可
 * tokens 取 prompt + completion（prompt 已含缓存，与用量页面板的 total.tokens 一致）
 * 五档窗口嵌套，用带 CASE 的单条 SQL 一次扫全表，避免按档重复扫描
 * @returns {Promise<object>} 每组 {tokens, requests, prompt, completion, cached}
 */
export async function getAgentTraySummary() {
  const adapter = await getAdapter();
  // 与面板共用同一周期口径：自然周期为今日/本周/本月/今年，滑动窗口为过去 24 小时/7/30/365 天
  const mode = await getPeriodMode();
  // timestamp 列存 UTC ISO 字符串，阈值换算成同一格式才能直接做字符串比较
  const thresholds = ["day", "week", "month", "year"].map((period) => {
    const range = resolvePeriod(period, mode);
    return range ? new Date(range.startMs).toISOString() : null;
  });

  // 每档四个累加列：输入侧三类之和（= prompt 已含缓存）、输出、缓存读取、请求数
  const bucketColumns = (alias, condition) => `
    COALESCE(SUM(CASE WHEN ${condition} THEN inputTokens + cacheReadTokens + cacheCreationTokens ELSE 0 END), 0) AS ${alias}Prompt,
    COALESCE(SUM(CASE WHEN ${condition} THEN outputTokens ELSE 0 END), 0) AS ${alias}Completion,
    COALESCE(SUM(CASE WHEN ${condition} THEN cacheReadTokens ELSE 0 END), 0) AS ${alias}Cached,
    COALESCE(SUM(CASE WHEN ${condition} THEN 1 ELSE 0 END), 0) AS ${alias}Requests`;

  const selections = [
    bucketColumns("day", "timestamp >= ?"),
    bucketColumns("week", "timestamp >= ?"),
    bucketColumns("month", "timestamp >= ?"),
    bucketColumns("year", "timestamp >= ?"),
    bucketColumns("all", "1 = 1"),
  ].join(",");

  // 窗口缺失（无有效阈值）时把该档条件降级为恒假，避免把 null 当参数传进 SQL
  // 每档的四个累加列各带一个占位符，同一阈值需要按列序重复绑定
  const params = thresholds.flatMap((value) => {
    const bound = value || "9999-12-31T00:00:00.000Z";
    return [bound, bound, bound, bound];
  });
  const rows = adapter.all(
    `SELECT ${selections} FROM agent_usage_events`,
    params,
  );
  const row = (rows && rows[0]) || {};

  const toBucket = (alias) => {
    const prompt = Number(row[`${alias}Prompt`]) || 0;
    const completion = Number(row[`${alias}Completion`]) || 0;
    return {
      tokens: prompt + completion,
      requests: Number(row[`${alias}Requests`]) || 0,
      prompt,
      completion,
      cached: Number(row[`${alias}Cached`]) || 0,
    };
  };

  return {
    day: toBucket("day"),
    week: toBucket("week"),
    month: toBucket("month"),
    year: toBucket("year"),
    all: toBucket("all"),
  };
}

/**
 * 明细列表（脱敏红线：不含会话正文与 Prompt 文本，事件本身就不含）。
 * @param {{limit?:number, offset?:number, startDate?:string, endDate?:string}} opts 分页参数与可选时间窗（ISO 8601 UTC）
 * @returns {Promise<Array<object>>} 事件明细
 */
export async function getAgentUsageEvents(opts = {}) {
  const adapter = await getAdapter();
  const limit = Math.min(Math.max((opts as any).limit || 100, 1), 500);
  const offset = Math.max((opts as any).offset || 0, 0);
  // 时间窗过滤：timestamp 列存 UTC ISO 字符串，直接字符串比较即可
  // （与 getAgentUsageSummary 的 where 数组拼接风格一致）
  const where = [];
  const params = [];
  if ((opts as any).startDate) {
    where.push("timestamp >= ?");
    params.push((opts as any).startDate);
  }
  if ((opts as any).endDate) {
    where.push("timestamp <= ?");
    params.push((opts as any).endDate);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  return adapter.all(
    `SELECT id, tool, model, timestamp, inputTokens, outputTokens,
            cacheCreationTokens, cacheReadTokens, thinkingTokens, cost,
            sessionId, projectPath, viaGateway
     FROM agent_usage_events ${whereSql}
     ORDER BY timestamp DESC LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );
}

/**
 * 统计符合时间窗的事件总数（明细分页用）。
 * @param {{startDate?:string, endDate?:string}} opts 可选时间窗（ISO 8601 UTC）
 * @returns {Promise<number>} 事件总数
 */
export async function countAgentUsageEvents(opts = {}) {
  const adapter = await getAdapter();
  const where = [];
  const params = [];
  if ((opts as any).startDate) {
    where.push("timestamp >= ?");
    params.push((opts as any).startDate);
  }
  if ((opts as any).endDate) {
    where.push("timestamp <= ?");
    params.push((opts as any).endDate);
  }
  const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
  const rows = adapter.all(
    `SELECT COUNT(*) AS n FROM agent_usage_events ${whereSql}`,
    params,
  );
  return rows && rows.length ? Number(rows[0].n) || 0 : 0;
}

/**
 * 清理超期事件（750 天保留期，ADR-0012）。
 * @returns {Promise<number>} 删除条数
 */
export async function pruneAgentUsageEvents() {
  const adapter = await getAdapter();
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 86400000).toISOString();
  const before = adapter.all("SELECT COUNT(*) AS n FROM agent_usage_events")[0].n;
  adapter.run("DELETE FROM agent_usage_events WHERE timestamp < ?", [cutoff]);
  const after = adapter.all("SELECT COUNT(*) AS n FROM agent_usage_events")[0].n;
  return before - after;
}


