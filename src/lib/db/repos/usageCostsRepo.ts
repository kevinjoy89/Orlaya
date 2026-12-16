import { getAdapter } from "../driver.js";
import { getSettings } from "./settingsRepo.js";
import { getUsageExchangeRates, type UsageExchangeRate } from "./usageExchangeRates.js";
import { maskApiKey } from "./usageRepo.js";
import { usageCostDay } from "./usageCostSnapshot.js";
import type { UsageCostDetail, UsageCurrency, UsageMoney, UsageCostGroup } from "@/shared/utils/usageMoney";

type Source = "gateway" | "local";
interface CostRow {
  id: string | number;
  day: string;
  bucket: string;
  model: string | null;
  canonicalModel: string | null;
  provider: string | null;
  connectionId: string | null;
  apiKey: string | null;
  endpoint: string | null;
  lastUsed: string;
  reference: number | null;
  referenceCurrency: UsageCurrency | null;
  channel: number | null;
  channelCurrency: UsageCurrency | null;
  legacy: number | null;
  legacyCurrency: UsageCurrency | null;
  legacyRequests: number;
  requests: number;
}
interface CostAccumulator {
  requests: number;
  legacyRequests: number;
  comparableRequests: number;
  pairedReference: number;
  pairedChannel: number;
  displayedSavings: number;
  allSavingsConverted: boolean;
  reference: Map<UsageCurrency, number>;
  channel: Map<UsageCurrency, number>;
  legacy: Map<UsageCurrency | null, number>;
  estimate: Map<UsageCurrency | null, number>;
}
const GATEWAY = {
  from: "usageHistory AS usage", id: "usage.requestDetailId", provider: "usage.provider",
  snapshot: "usage.costSnapshot", cost: "usage.cost", dimensions: "usage",
  day: "strftime('%Y-%m-%d', usage.timestamp, 'localtime')",
  legacyCurrency: "CASE WHEN usage.provider = 'funtoken-api' THEN NULL ELSE 'USD' END",
};
const LOCAL = {
  from: "agent_usage_events AS usage LEFT JOIN usageHistory AS gateway ON gateway.id = usage.matchedUhId",
  id: "usage.id", provider: "gateway.provider",
  snapshot: "CASE WHEN gateway.id IS NOT NULL THEN gateway.costSnapshot ELSE usage.costSnapshot END",
  cost: "CASE WHEN gateway.id IS NOT NULL THEN gateway.cost ELSE usage.cost END", dimensions: "gateway",
  day: "CASE WHEN gateway.id IS NOT NULL THEN strftime('%Y-%m-%d', gateway.timestamp, 'localtime') ELSE usage.dateKey END",
  legacyCurrency: "CASE WHEN gateway.id IS NOT NULL AND gateway.provider = 'funtoken-api' THEN NULL ELSE 'USD' END",
};
function selectCosts(source: Source, filter: string, hourly = false) {
  const { from, id, provider, snapshot, cost, dimensions, legacyCurrency, day: fallbackDay } = source === "gateway" ? GATEWAY : LOCAL;
  const field = (path: string) => "json_extract((" + snapshot + "), '" + path + "')";
  const day = "COALESCE(" + field("$.day") + ", " + fallbackDay + ")";
  const bucket = hourly ? "strftime('%Y-%m-%dT%H:%M:00Z', usage.timestamp)" : day;
  const legacy = "((" + snapshot + ") IS NULL OR COALESCE(" + field("$.legacy") + ", 0) = 1)";
  return "SELECT " + id + " AS id, " + day + " AS day, " + bucket + " AS bucket, usage.model AS model, " +
    field("$.reference.rate.model") + " AS canonicalModel, " + provider + " AS provider, " +
    dimensions + ".connectionId AS connectionId, " + dimensions + ".apiKey AS apiKey, " + dimensions + ".endpoint AS endpoint, " +
    "usage.timestamp AS lastUsed, " + field("$.reference.amount") + " AS reference, " + field("$.reference.rate.currency") + " AS referenceCurrency, " +
    field("$.channel.amount") + " AS channel, " + field("$.channel.rate.currency") + " AS channelCurrency, " +
    "CASE WHEN " + legacy + " AND (" + cost + ") > 0 THEN (" + cost + ") END AS legacy, " + legacyCurrency + " AS legacyCurrency, " +
    legacy + " AS legacyRequests FROM " + from + " " + filter;
}
async function loadDisplayRates(rows: CostRow[], currency: UsageCurrency) {
  return getUsageExchangeRates(rows.filter((row) =>
    [row.referenceCurrency, row.channelCurrency, row.legacy != null ? row.legacyCurrency : null]
      .some((value) => value != null && value !== currency)).map((row) => row.day));
}
/**
 * Convert one amount into the global display currency.
 *
 * A null result means the amount cannot be shown in that currency: it stays
 * unknown instead of degrading to zero, so callers must keep it out of sums.
 *
 * @param amount Source amount, or null when the record has no price
 * @param currency Currency of the source amount, or null when unknown
 * @param target Global display currency
 * @param rate Exchange rate for the record's day, when a conversion is needed
 * @return The converted amount, or null when it cannot be converted
 */
export function convertUsageMoney(amount: number | null, currency: UsageCurrency | null, target: UsageCurrency, rate?: UsageExchangeRate): UsageMoney | null {
  if (amount == null || !Number.isFinite(amount) || !currency) return null;
  if (currency === target || !rate) return { amount, currency };
  return { amount: target === "CNY" ? amount * rate.cnyPerUsd : amount / rate.cnyPerUsd, currency: target };
}
function projectRow(row: CostRow, currency: UsageCurrency, rate?: UsageExchangeRate): UsageCostDetail {
  const reference = convertUsageMoney(row.reference, row.referenceCurrency, currency, rate);
  const channel = convertUsageMoney(row.channel, row.channelCurrency, currency, rate);
  const savings = reference && channel?.currency === reference.currency
    ? { amount: reference.amount - channel.amount, currency: reference.currency } : null;
  const legacy = convertUsageMoney(row.legacy, row.legacyCurrency, currency, rate)
    ?? (row.legacy != null ? { amount: row.legacy, currency: null } : null);
  return { reference, channel, savings, legacy,
    discount: savings && reference.amount > 0 ? savings.amount / reference.amount : null,
    exchangeRate: [row.referenceCurrency, row.channelCurrency, row.legacy != null ? row.legacyCurrency : null]
      .some((unit) => unit != null && unit !== currency) ? rate ?? null : null };
}
function accumulator(): CostAccumulator {
  return { requests: 0, legacyRequests: 0, comparableRequests: 0, pairedReference: 0, pairedChannel: 0,
    displayedSavings: 0, allSavingsConverted: true, reference: new Map(), channel: new Map(), legacy: new Map(), estimate: new Map() };
}
function addCost(total: CostAccumulator, row: CostRow, projected: UsageCostDetail, currency: UsageCurrency, rate?: UsageExchangeRate) {
  total.requests += row.requests;
  total.legacyRequests += row.legacyRequests;
  for (const key of ["reference", "channel", "legacy"] as const) {
    const money = projected[key];
    if (money) total[key].set(money.currency, (total[key].get(money.currency) ?? 0) + money.amount);
  }
  const estimate = projected.reference ?? projected.legacy;
  if (estimate) total.estimate.set(estimate.currency, (total.estimate.get(estimate.currency) ?? 0) + estimate.amount);
  const reference = convertUsageMoney(row.reference, row.referenceCurrency, "USD", rate);
  const channel = convertUsageMoney(row.channel, row.channelCurrency, "USD", rate);
  if (reference?.currency === "USD" && channel?.currency === "USD") {
    total.comparableRequests += row.requests;
    total.pairedReference += reference.amount;
    total.pairedChannel += channel.amount;
    const savings = convertUsageMoney(reference.amount - channel.amount, "USD", currency, rate);
    if (savings?.currency === currency) total.displayedSavings += savings.amount;
    else total.allSavingsConverted = false;
  }
}
function finalize(total: CostAccumulator, currency: UsageCurrency) {
  const toMoney = <T extends UsageCurrency | null>(amounts: Map<T, number>): { amount: number; currency: T }[] =>
    Array.from(amounts, ([unit, amount]) => ({ amount, currency: unit }))
      .sort((left, right) => Number(right.currency === currency) - Number(left.currency === currency));
  const difference = total.pairedReference - total.pairedChannel;
  return { requests: total.requests, reference: toMoney(total.reference), channel: toMoney(total.channel),
    legacy: toMoney(total.legacy), estimate: toMoney(total.estimate),
    savings: total.comparableRequests > 0
      ? (total.allSavingsConverted ? { amount: total.displayedSavings, currency } : { amount: difference, currency: "USD" as const }) : null,
    discount: total.pairedReference > 0 ? difference / total.pairedReference : null,
    comparableRequests: total.comparableRequests, legacyRequests: total.legacyRequests };
}
export async function getUsageCostSummary(source: Source, window: { startDate?: string; endDate?: string; bucketKind?: "hour" | "day" }) {
  const db = await getAdapter();
  const parameters: string[] = [];
  const conditions: string[] = [];
  if (window.startDate) { parameters.push(window.startDate); conditions.push("usage.timestamp >= ?"); }
  if (window.endDate) { parameters.push(window.endDate); conditions.push("usage.timestamp <= ?"); }
  const filter = conditions.length ? "WHERE " + conditions.join(" AND ") : "";
  const rows = db.all("WITH costs AS (" + selectCosts(source, filter, window.bucketKind === "hour") + ") " +
    "SELECT day, bucket, model, canonicalModel, provider, connectionId, apiKey, endpoint, referenceCurrency, channelCurrency, legacyCurrency, " +
    "MAX(lastUsed) AS lastUsed, SUM(reference) AS reference, SUM(channel) AS channel, SUM(legacy) AS legacy, " +
    "SUM(legacyRequests) AS legacyRequests, COUNT(*) AS requests FROM costs " +
    "GROUP BY day, bucket, model, canonicalModel, provider, connectionId, apiKey, endpoint, referenceCurrency, channelCurrency, legacyCurrency, " +
    "reference IS NULL, channel IS NULL ORDER BY bucket", parameters) as CostRow[];
  const currency = (await getSettings()).usageCostCurrency === "CNY" ? "CNY" : "USD";
  const rates = await loadDisplayRates(rows, currency);
  const total = accumulator();
  type Group = { label: string; total: CostAccumulator; models: Set<string>; items: Map<string, Group>;
    providers: Map<string, Group>; model?: string; provider?: string; lastUsed: string };
  const groups = { byModel: new Map<string, Group>(), byRawModel: new Map<string, Group>(), byProvider: new Map<string, Group>(), buckets: new Map<string, Group>(),
    byAccount: new Map<string, Group>(), byApiKey: new Map<string, Group>(), byEndpoint: new Map<string, Group>() };
  const connections = new Map<string, string>((source === "gateway" ? db.all("SELECT id, name, email FROM providerConnections") : [])
    .map((row) => [String(row.id), String(row.name || row.email || row.id)]));
  const keys = new Map<string, string>((source === "gateway" ? db.all("SELECT key, name FROM apiKeys") : []).map((row) => [String(row.key).trim(), String(row.name || "")]));
  for (const row of rows) {
    const rate = rates.get(row.day);
    const projected = projectRow(row, currency, rate);
    addCost(total, row, projected, currency, rate);
    const addGroup = (map: Map<string, Group>, key: string, details = false): Group | undefined => {
      if (!key) return;
      if (!map.has(key)) map.set(key, { label: key, total: accumulator(), models: new Set(), items: new Map(), providers: new Map(), lastUsed: row.lastUsed });
      const entry = map.get(key)!;
      addCost(entry.total, row, projected, currency, rate);
      if (row.model) entry.models.add(row.model);
      if (row.lastUsed > entry.lastUsed) entry.lastUsed = row.lastUsed;
      if (details) {
        const item = addGroup(entry.items, JSON.stringify([row.model, row.provider]));
        if (item) { item.model = row.model ?? ""; item.provider = row.provider ?? ""; }
        addGroup(entry.providers, row.provider ?? "");
      }
      return entry;
    };
    const hour = window.bucketKind === "hour" && row.bucket ? new Date(row.bucket).getHours() : null;
    const bucket = hour == null ? row.bucket : usageCostDay(row.bucket) + " " + String(hour).padStart(2, "0") + ":00";
    addGroup(groups.byModel, row.canonicalModel || row.model || "", true);
    addGroup(groups.byRawModel, row.model ?? "");
    addGroup(groups.byProvider, row.provider ?? "");
    addGroup(groups.buckets, bucket);
    if (source === "gateway") {
      if (row.connectionId) addGroup(groups.byAccount, connections.get(row.connectionId) || "Account " + row.connectionId.slice(0, 8) + "...", true);
      const masked = maskApiKey(row.apiKey);
      const keyName = keys.get(row.apiKey?.trim()) || masked || "Local (No API Key)";
      addGroup(groups.byApiKey, masked ? keyName + " (" + masked + ")" : keyName, true);
      addGroup(groups.byEndpoint, row.endpoint || "Unknown", true);
    }
  }
  const serialize = (map: Map<string, Group>): UsageCostGroup[] => Array.from(map, ([key, entry]) => ({
    key, label: entry.label, totals: finalize(entry.total, currency), models: [...entry.models],
    items: serialize(entry.items), providers: serialize(entry.providers), model: entry.model, provider: entry.provider, lastUsed: entry.lastUsed }));
  // Publication dates of the rates that converted any amount, so a surface that
  // shows a converted total can also say which day the rate came from
  const rateDates = [...new Set(rows.flatMap((row) => {
    const rate = rates.get(row.day);
    if (!rate) return [];
    const converted = [row.referenceCurrency, row.channelCurrency, row.legacy != null ? row.legacyCurrency : null]
      .some((unit) => unit != null && unit !== currency);
    return converted ? [rate.date] : [];
  }))].sort();
  return { currency, rateDates, total: finalize(total, currency), byModel: serialize(groups.byModel), byRawModel: serialize(groups.byRawModel), byProvider: serialize(groups.byProvider),
    byAccount: serialize(groups.byAccount), byApiKey: serialize(groups.byApiKey), byEndpoint: serialize(groups.byEndpoint),
    buckets: serialize(groups.buckets).sort((left, right) => left.key.localeCompare(right.key)) };
}
export async function getUsageCostDetails(source: Source, ids: (string | number)[]) {
  const result = new Map<string | number, UsageCostDetail>();
  if (ids.length === 0) return result;
  const db = await getAdapter();
  const { id } = source === "gateway" ? GATEWAY : LOCAL;
  const filter = "WHERE " + id + " IN (" + ids.map(() => "?").join(", ") + ") ORDER BY usage.id DESC";
  const rows = db.all(selectCosts(source, filter), ids) as CostRow[];
  const currency = (await getSettings()).usageCostCurrency === "CNY" ? "CNY" : "USD";
  const rates = await loadDisplayRates(rows, currency);
  for (const row of rows) if (!result.has(row.id)) result.set(row.id, projectRow(row, currency, rates.get(row.day)));
  return result;
}
