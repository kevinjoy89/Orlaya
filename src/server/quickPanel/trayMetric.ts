// Menu bar metric values for the macOS tray title.
//
// The tray summary already carries tokens and requests, but the menu bar can
// also show the reference cost and the lowest remaining quota. Both need more
// than a counter, so they are computed here and the shell only formats a
// display value. Everything that leaves this module is sanitized: the quota
// scope snapshot keeps percentages only, never account labels, provider
// diagnostics or credentials.
import { getAdapter } from "@/lib/db/driver.js";
import { parseJson, stringifyJson } from "@/lib/db/helpers/jsonCol.js";
import { getSettings } from "@/lib/db/repos/settingsRepo.js";
import { getUsageCostSummary } from "@/lib/db/repos/usageCostsRepo.js";
import { getAgentTraySummary } from "@/lib/db/repos/agentUsageRepo.js";
import { getTraySummary } from "@/lib/db/repos/usageRepo.js";
import { resolvePeriod, USAGE_PERIODS, type UsagePeriod } from "@/lib/usagePeriod.js";

/** Metrics the menu bar can show; `icon` is the plain template icon. */
export const TRAY_METRIC_VALUES = ["icon", "tokens", "cost", "requests", "lowestQuota"] as const;
export type TrayMetricValue = (typeof TRAY_METRIC_VALUES)[number];

/** Sources the usage metrics follow, matching the shell setting. */
export const TRAY_METRIC_SOURCES = ["gateway", "local"] as const;
export type TrayMetricSource = (typeof TRAY_METRIC_SOURCES)[number];

/** Query accepted by the metric endpoint. */
export interface TrayMetricQuery {
  metric: string;
  period: string;
  source: string;
}

/**
 * Validated metric query, or the reason it was rejected.
 *
 * @param query Raw query values
 * @return The validated query, or a client-facing error
 */
export function parseTrayMetricQuery(query: TrayMetricQuery): { ok: boolean; error?: string } {
  if (!TRAY_METRIC_VALUES.includes(query.metric as TrayMetricValue)) {
    return { ok: false, error: "Invalid tray metric" };
  }
  if (!USAGE_PERIODS.includes(query.period as UsagePeriod)) {
    return { ok: false, error: "Invalid tray metric period" };
  }
  if (!TRAY_METRIC_SOURCES.includes(query.source as TrayMetricSource)) {
    return { ok: false, error: "Invalid tray metric source" };
  }
  return { ok: true };
}

/** Value the menu bar renders; `unknown` means clear the title. */
export interface TrayMetricValueResult {
  status: "known" | "unknown";
  metric: string;
  tokens?: number;
  requests?: number;
  amount?: number;
  currency?: "USD" | "CNY";
  percent?: number;
}

/** One project as the quota scope snapshot stores it. */
interface ScopeEntry {
  id: string;
  enabled: boolean;
  quotaCapable: boolean;
  source: "provider" | "local";
  worstPercent: number | null;
}

/** `_meta` key holding the published scope snapshot. */
export const WATCH_SCOPE_META_KEY = "trayQuotaScope";

/** Maximum entries one published snapshot may carry. */
export const WATCH_SCOPE_MAX_ENTRIES = 500;

/**
 * Sanitize one published scope entry, dropping anything the metric cannot use.
 *
 * Only the fields the lowest-percentage reduction needs survive, so account
 * labels, provider diagnostics and credentials can never reach storage even if
 * a caller sends them.
 *
 * @param raw Candidate entry from the request body
 * @return The safe entry, or null when it is unusable
 */
function sanitizeScopeEntry(raw: unknown): ScopeEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id) return null;
  if (typeof record.enabled !== "boolean" || typeof record.quotaCapable !== "boolean") return null;
  const source = record.source === "local" ? "local" : record.source === "provider" ? "provider" : null;
  if (!source) return null;
  const worstPercent = record.worstPercent;
  if (worstPercent !== null && (typeof worstPercent !== "number" || !Number.isFinite(worstPercent))) {
    return null;
  }
  return {
    id,
    enabled: record.enabled,
    quotaCapable: record.quotaCapable,
    source,
    worstPercent: worstPercent as number | null,
  };
}

/**
 * Replace the published quota scope snapshot.
 *
 * The quick panel is the only place that refreshes provider quota, so it
 * publishes the percentages it already computed; the menu bar then follows the
 * watch scope without the gateway calling a single provider.
 *
 * @param entries Projects to publish
 * @return Number of entries stored
 */
export async function writeWatchScope(entries: unknown): Promise<number> {
  const safe: ScopeEntry[] = [];
  for (const raw of Array.isArray(entries) ? entries : []) {
    if (safe.length >= WATCH_SCOPE_MAX_ENTRIES) break;
    const entry = sanitizeScopeEntry(raw);
    if (entry) safe.push(entry);
  }
  const db = await getAdapter();
  db.run(
    `INSERT INTO _meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [WATCH_SCOPE_META_KEY, stringifyJson(safe)],
  );
  return safe.length;
}

/**
 * Read the published quota scope snapshot.
 *
 * @return Valid entries in stored order; empty when nothing was published
 */
export async function readWatchScope(): Promise<ScopeEntry[]> {
  const db = await getAdapter();
  const row = db.get(`SELECT value FROM _meta WHERE key = ?`, [WATCH_SCOPE_META_KEY]);
  const parsed = parseJson(row?.value ?? null, null);
  if (!Array.isArray(parsed)) return [];
  const entries: ScopeEntry[] = [];
  for (const raw of parsed) {
    const entry = sanitizeScopeEntry(raw);
    if (entry) entries.push(entry);
  }
  return entries;
}

/**
 * Lowest remaining percentage inside the watch scope.
 *
 * Without stars the scope is every enabled project that can report quota; with
 * stars it is only the enabled starred ones. A star that matches nothing keeps
 * the scope empty rather than widening it, and unknown percentages are skipped
 * instead of counted as zero.
 *
 * @param entries Published scope snapshot
 * @param stars Persisted starred project ids
 * @return The tightest known percentage, or null when nothing is comparable
 */
export function lowestWatchedPercent(entries: ScopeEntry[], stars: string[]): number | null {
  const starred = Array.isArray(stars) ? stars.filter((id) => typeof id === "string" && id.trim()) : [];
  const watched = starred.length > 0
    ? entries.filter((entry) => starred.includes(entry.id) && entry.enabled && entry.quotaCapable)
    : entries.filter((entry) => entry.enabled && entry.quotaCapable);
  let lowest: number | null = null;
  for (const entry of watched) {
    const value = entry.worstPercent;
    if (typeof value !== "number" || !Number.isFinite(value)) continue;
    if (lowest === null || value < lowest) lowest = value;
  }
  return lowest;
}

/**
 * Build the menu bar value for one metric.
 *
 * @param query Validated metric, period and source
 * @return The value to render, or an explicit unknown
 */
export async function buildTrayMetric(query: TrayMetricQuery): Promise<TrayMetricValueResult> {
  const parsed = parseTrayMetricQuery(query);
  if (!parsed.ok) throw new Error(parsed.error ?? "Invalid tray metric query");
  const { metric, period, source } = query;
  if (metric === "icon") return { status: "unknown", metric };

  if (metric === "tokens" || metric === "requests") {
    const summary = source === "local" ? await getAgentTraySummary() : await getTraySummary();
    const bucket = (summary as Record<string, Record<string, number>>)[period];
    if (!bucket) return { status: "unknown", metric };
    const value = metric === "tokens" ? bucket.tokens : bucket.requests;
    if (typeof value !== "number" || !Number.isFinite(value)) return { status: "unknown", metric };
    return metric === "tokens"
      ? { status: "known", metric, tokens: value }
      : { status: "known", metric, requests: value };
  }

  if (metric === "cost") {
    const range = resolvePeriod(period, (await getSettings()).usagePeriodMode === "rolling" ? "rolling" : "calendar");
    const summary = await getUsageCostSummary(source === "local" ? "local" : "gateway", {
      startDate: range ? new Date(range.startMs).toISOString() : undefined,
      endDate: range ? new Date(range.endMs).toISOString() : undefined,
      bucketKind: "day",
    });
    const currency: "USD" | "CNY" = summary.currency === "CNY" ? "CNY" : "USD";
    const reference = summary.total.reference.find((money) => money.currency === currency);
    if (!reference || typeof reference.amount !== "number" || !Number.isFinite(reference.amount)) {
      return { status: "unknown", metric };
    }
    return { status: "known", metric, amount: reference.amount, currency };
  }

  // lowestQuota ignores the usage period and source: it follows the watch scope
  const stars = (await getSettings()).quotaWatchlist as string[];
  const percent = lowestWatchedPercent(await readWatchScope(), stars);
  if (percent === null) return { status: "unknown", metric };
  return { status: "known", metric, percent };
}
