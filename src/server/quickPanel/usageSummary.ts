// Sanitized usage aggregate for the restricted quick panel.
//
// The gateway trims here: the panel receives per-bucket and per-ranking
// aggregates plus display labels only, never prompts, request bodies,
// credentials or API keys. Both sources share the reference cost basis: the
// snapshot amount recorded with each usage row is converted into the global
// display currency with the exchange rate of the day the usage happened.
import { getAdapter } from "@/lib/db/driver.js";
import { parseJson } from "@/lib/db/helpers/jsonCol.js";
import { getSettings } from "@/lib/db/repos/settingsRepo.js";
import { convertUsageMoney } from "@/lib/db/repos/usageCostsRepo.js";
import {
  getUsageExchangeRates,
  type UsageExchangeRate,
} from "@/lib/db/repos/usageExchangeRates.js";
import { getProviderNameMap } from "@/lib/usageProviders.js";
import { getPeriodMode, resolvePeriod, USAGE_PERIODS, type UsagePeriod } from "@/lib/usagePeriod.js";
import { agentToolName } from "@/shared/constants/agentTools.js";
import {
  usageDimensionsFor,
  type QuickPanelUsageSnapshot,
  type UsageAmount,
  type UsageBucket,
  type UsageCurrency,
  type UsageDimension,
  type UsageRankingRow,
  type UsageSource,
  type UsageTotals,
} from "@/shared/quickPanel/usage.js";

export interface QuickPanelUsageQuery {
  source: UsageSource;
  period: UsagePeriod;
}

export interface ParsedUsageQuery {
  ok: boolean;
  query?: QuickPanelUsageQuery;
  error?: string;
}

const HOUR_MS = 3600000;
const HOUR_BUCKET_COUNT = 24;

/**
 * Parse the source and period accepted by the quick panel usage endpoint.
 *
 * @param searchParams Raw query parameters of the request
 * @return The validated query, or a client-facing validation error
 */
export function parseUsageQuery(searchParams: URLSearchParams): ParsedUsageQuery {
  const sourceRaw = searchParams.get("source") ?? "gateway";
  if (sourceRaw !== "gateway" && sourceRaw !== "local") {
    return { ok: false, error: "Invalid usage source" };
  }
  const periodRaw = searchParams.get("period") ?? "day";
  if (!USAGE_PERIODS.includes(periodRaw as UsagePeriod)) {
    return { ok: false, error: "Invalid usage period" };
  }
  return { ok: true, query: { source: sourceRaw, period: periodRaw as UsagePeriod } };
}

/** One raw usage record reduced to the fields the aggregate needs. */
interface UsageRecord {
  /** Local calendar day `YYYY-MM-DD` of the usage */
  day: string;
  /** Local clock hour 0..23 of the usage */
  hour: number;
  input: number;
  output: number;
  cached: number;
  requests: number;
  /** Reference amount with its own currency, or null when the record has no price */
  reference: { amount: number; currency: UsageCurrency | null } | null;
  model: string;
  provider: string;
  tool: string;
}

type Adapter = Awaited<ReturnType<typeof getAdapter>>;

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function localDay(ts: number): string {
  const date = new Date(ts);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
}

function readReference(snapshot: unknown): UsageRecord["reference"] {
  if (!snapshot || typeof snapshot !== "object") return null;
  const charge = (snapshot as Record<string, unknown>).reference;
  if (!charge || typeof charge !== "object") return null;
  const amount = (charge as Record<string, unknown>).amount;
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) return null;
  const rate = (charge as Record<string, unknown>).rate;
  const currency = rate && typeof rate === "object" ? (rate as Record<string, unknown>).currency : null;
  return { amount, currency: currency === "USD" || currency === "CNY" ? currency : null };
}

function gatewayRecords(adapter: Adapter, startIso: string): UsageRecord[] {
  const rows = (adapter as any).all(
    `SELECT timestamp, provider, model, promptTokens, completionTokens, tokens, costSnapshot
     FROM usageHistory WHERE timestamp >= ? ORDER BY timestamp ASC`,
    [startIso],
  ) as Record<string, unknown>[];
  return rows.map((row) => {
    const tokens = (parseJson(row.tokens as string, {}) ?? {}) as Record<string, unknown>;
    const input = count(tokens.prompt_tokens ?? tokens.input_tokens) || count(row.promptTokens);
    const output = count(tokens.completion_tokens ?? tokens.output_tokens) || count(row.completionTokens);
    const cached = count(tokens.cached_tokens ?? tokens.cache_read_input_tokens);
    const at = new Date(String(row.timestamp));
    return {
      day: localDay(at.getTime()),
      hour: at.getHours(),
      input,
      output,
      cached,
      requests: 1,
      reference: readReference(parseJson(row.costSnapshot as string, null)),
      model: String(row.model || ""),
      provider: String(row.provider || ""),
      tool: "",
    };
  });
}

function localRecords(adapter: Adapter, startIso: string): UsageRecord[] {
  const rows = (adapter as any).all(
    `SELECT timestamp, tool, model, inputTokens, outputTokens, cacheReadTokens, cacheCreationTokens, costSnapshot
     FROM agent_usage_events WHERE timestamp >= ? ORDER BY timestamp ASC`,
    [startIso],
  ) as Record<string, unknown>[];
  return rows.map((row) => {
    const at = new Date(String(row.timestamp));
    // The input side already counts cache reads and cache writes once.
    const input =
      count(row.inputTokens) + count(row.cacheReadTokens) + count(row.cacheCreationTokens);
    return {
      day: localDay(at.getTime()),
      hour: at.getHours(),
      input,
      output: count(row.outputTokens),
      cached: count(row.cacheReadTokens),
      requests: 1,
      reference: readReference(parseJson(row.costSnapshot as string, null)),
      model: String(row.model || ""),
      provider: "",
      tool: String(row.tool || ""),
    };
  });
}

/**
 * One aggregate group: comparable token counters plus amounts kept per currency
 * and per usage day.
 *
 * Amounts stay split by day because a cross-day total must convert every record
 * with the exchange rate of the day it happened, not with a single rate.
 */
interface Group {
  input: number;
  output: number;
  cached: number;
  requests: number;
  amounts: Map<string, Map<UsageCurrency | null, number>>;
}

function emptyGroup(): Group {
  return { input: 0, output: 0, cached: 0, requests: 0, amounts: new Map() };
}

function addRecord(group: Group, record: UsageRecord) {
  group.input += record.input;
  group.output += record.output;
  group.cached += record.cached;
  group.requests += record.requests;
  if (!record.reference) return;
  let byDay = group.amounts.get(record.day);
  if (!byDay) {
    byDay = new Map();
    group.amounts.set(record.day, byDay);
  }
  byDay.set(record.reference.currency, (byDay.get(record.reference.currency) ?? 0) + record.reference.amount);
}

/**
 * Convert a group's amounts into the display currency.
 *
 * An amount that cannot be converted stays unknown instead of being added as
 * zero, so a group with no convertible price reports a null cost.
 *
 * @param group Aggregate group
 * @param currency Global display currency
 * @param rate Exchange rate of the group's day, when a conversion is needed
 * @return The converted cost, or null when nothing is comparable
 */
function groupCost(
  group: Group,
  currency: UsageCurrency,
  rates: Map<string, UsageExchangeRate>,
): UsageAmount | null {
  if (group.amounts.size === 0) return null;
  let total = 0;
  let comparable = false;
  for (const [day, byCurrency] of group.amounts) {
    const rate = rates.get(day);
    for (const [unit, amount] of byCurrency) {
      const converted = convertUsageMoney(amount, unit, currency, rate);
      if (!converted || converted.currency !== currency) continue;
      total += converted.amount;
      comparable = true;
    }
  }
  return comparable ? { amount: total, currency } : null;
}

function groupTotals(
  group: Group,
  currency: UsageCurrency,
  rates: Map<string, UsageExchangeRate>,
): UsageTotals {
  return {
    tokens: group.input + group.output,
    input: group.input,
    output: group.output,
    cached: group.cached,
    requests: group.requests,
    cost: groupCost(group, currency, rates),
  };
}

/**
 * Build the bucket keys for one period.
 *
 * The day period yields exactly 24 local hour buckets starting at the period
 * start, and every other period one key per local day. Missing and future slots
 * are part of the list, so the chart never has to invent a gap.
 *
 * @param period Selected period
 * @param startMs Period start in milliseconds
 * @param bucketCount Day bucket count for non-day periods
 * @return Bucket keys in chronological order
 */
export function usageBucketKeys(
  period: UsagePeriod,
  startMs: number,
  bucketCount: number,
): string[] {
  if (period === "day") {
    return Array.from({ length: HOUR_BUCKET_COUNT }, (_, index) => {
      const at = new Date(startMs + index * HOUR_MS);
      return `${localDay(at.getTime())} ${String(at.getHours()).padStart(2, "0")}:00`;
    });
  }
  const keys: string[] = [];
  const start = new Date(startMs);
  for (let index = 0; index < bucketCount; index += 1) {
    const day = new Date(start);
    day.setDate(day.getDate() + index);
    keys.push(localDay(day.getTime()));
  }
  return keys;
}

function dayStartMs(ts: number): number {
  const date = new Date(ts);
  date.setHours(0, 0, 0, 0);
  return date.getTime();
}

/**
 * Local midnight of the earliest record, or today when there is no record.
 *
 * @param records Records already read for the selected period
 * @param now Current timestamp
 * @return Local midnight in milliseconds
 */
function earliestRecordDayMs(records: UsageRecord[], now: number): number {
  if (records.length === 0) return dayStartMs(now);
  return records.reduce((earliest, record) => {
    const at = Date.parse(`${record.day}T00:00:00`);
    return Number.isFinite(at) ? Math.min(earliest, at) : earliest;
  }, dayStartMs(now));
}

/**
 * Whole local days between two midnights.
 *
 * @param startMs Earlier local midnight
 * @param endMs Later timestamp
 * @return Non-negative day difference
 */
function daysBetween(startMs: number, endMs: number): number {
  return Math.max(0, Math.round((dayStartMs(endMs) - dayStartMs(startMs)) / 86400000));
}

/**
 * Build the sanitized usage snapshot for one source and period.
 *
 * @param query Validated source and period
 * @return The sanitized snapshot
 */
export async function buildQuickPanelUsageSnapshot(
  query: QuickPanelUsageQuery,
): Promise<QuickPanelUsageSnapshot> {
  const adapter = await getAdapter();
  const mode = await getPeriodMode();
  const range = resolvePeriod(query.period, mode);
  const now = Date.now();
  const hourly = query.period === "day";
  const currency: UsageCurrency = (await getSettings()).usageCostCurrency === "CNY" ? "CNY" : "USD";
  const startIso = new Date(range ? range.startMs : 0).toISOString();
  const records = query.source === "gateway" ? gatewayRecords(adapter, startIso) : localRecords(adapter, startIso);

  // "All time" has no fixed window: span from the earliest record to today so
  // the daily series starts at real data instead of at an arbitrary date.
  const bucketKeys =
    range || query.period !== "all"
      ? usageBucketKeys(query.period, range ? range.startMs : now, range ? range.bucketCount : 1)
      : usageBucketKeys(
          "all",
          earliestRecordDayMs(records, now),
          daysBetween(earliestRecordDayMs(records, now), now) + 1,
        );
  const bucketKeyOf = (record: UsageRecord) =>
    hourly ? `${record.day} ${String(record.hour).padStart(2, "0")}:00` : record.day;

  const buckets = new Map<string, Group>(bucketKeys.map((key) => [key, emptyGroup()]));
  const rankings: Record<UsageDimension, Map<string, Group>> = {
    model: new Map(),
    provider: new Map(),
    tool: new Map(),
  };
  const total = emptyGroup();

  const addRanking = (dimension: UsageDimension, key: string, record: UsageRecord) => {
    if (!key) return;
    const map = rankings[dimension];
    let group = map.get(key);
    if (!group) {
      group = emptyGroup();
      map.set(key, group);
    }
    addRecord(group, record);
  };

  for (const record of records) {
    addRecord(total, record);
    const bucketKey = bucketKeyOf(record);
    let bucket = buckets.get(bucketKey);
    if (!bucket) {
      bucket = emptyGroup();
      buckets.set(bucketKey, bucket);
    }
    addRecord(bucket, record);
    addRanking("model", record.model, record);
    if (query.source === "gateway") addRanking("provider", record.provider, record);
    else addRanking("tool", record.tool, record);
  }

  const days = [...new Set([...buckets.keys()].map((key) => key.split(" ")[0]))];
  const rates = await getUsageExchangeRates(days);
  const providerNames = query.source === "gateway" ? await getProviderNameMap() : {};

  const labelOf = (dimension: UsageDimension, key: string) => {
    if (dimension === "provider") {
      const names = providerNames as Record<string, string>;
      return Object.hasOwn(names, key) ? names[key] : key;
    }
    if (dimension === "tool") return agentToolName(key);
    return key;
  };

  const finalBuckets: UsageBucket[] = [...buckets.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([key, group]) => ({
      key,
      ...groupTotals(group, currency, rates),
    }));

  const finalRankings: Record<UsageDimension, UsageRankingRow[]> = { model: [], provider: [], tool: [] };
  for (const dimension of usageDimensionsFor(query.source)) {
    const rows: UsageRankingRow[] = [...rankings[dimension].entries()]
      .map(([key, group]) => ({
        key,
        label: labelOf(dimension, key),
        ...groupTotals(group, currency, rates),
      }))
      .sort((left, right) => right.tokens - left.tokens || left.key.localeCompare(right.key));
    finalRankings[dimension] = rows;
  }

  return {
    source: query.source,
    period: query.period,
    currency,
    bucketKind: hourly ? "hour" : "day",
    totals: groupTotals(total, currency, rates),
    buckets: finalBuckets,
    rankings: finalRankings,
    dimensions: usageDimensionsFor(query.source).filter(
      (dimension) => finalRankings[dimension].length > 0,
    ),
  };
}
