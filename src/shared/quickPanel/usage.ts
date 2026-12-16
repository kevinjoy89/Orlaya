// Shared contract for the quick panel usage page.
//
// The gateway trims every field here before it leaves the server: the panel
// receives aggregates and display labels only, never request bodies, prompts,
// credentials or API keys. The same shapes are used by the endpoint handler and
// by the panel-side parser, so both sides stay in sync.

/** The two mutually exclusive usage domains the panel can read. */
export type UsageSource = "gateway" | "local";

/** Chart and ranking metric selectable on the usage page. */
export type UsageMetric = "tokens" | "cost" | "requests";

/** Ranking dimension selectable on the usage page. */
export type UsageDimension = "model" | "provider" | "tool";

/** Display currency resolved from the global usage cost setting. */
export type UsageCurrency = "USD" | "CNY";

/** An amount already converted into the global display currency. */
export interface UsageAmount {
  amount: number;
  currency: UsageCurrency;
}

/** Aggregate numbers for one period, bucket or ranking row. */
export interface UsageTotals {
  tokens: number;
  input: number;
  output: number;
  cached: number;
  requests: number;
  /** Reference cost, or null when no record in the group has a known price. */
  cost: UsageAmount | null;
}

/** One chart bucket; `key` is `YYYY-MM-DD HH:00` for hours and `YYYY-MM-DD` for days. */
export interface UsageBucket extends UsageTotals {
  key: string;
}

/** One ranking row; `label` is the display name of the dimension value. */
export interface UsageRankingRow extends UsageTotals {
  key: string;
  label: string;
}

export interface UsageRankings {
  model: UsageRankingRow[];
  provider: UsageRankingRow[];
  tool: UsageRankingRow[];
}

/** Sanitized usage aggregate for exactly one source and period. */
export interface QuickPanelUsageSnapshot {
  source: UsageSource;
  period: "day" | "week" | "month" | "year" | "all";
  currency: UsageCurrency;
  /** Chart granularity: hourly buckets for the day period, daily otherwise. */
  bucketKind: "hour" | "day";
  totals: UsageTotals;
  buckets: UsageBucket[];
  rankings: UsageRankings;
  /** Dimensions that carry at least one row; unavailable dimensions are hidden. */
  dimensions: UsageDimension[];
}

export const QUICK_PANEL_USAGE_PATH = "/api/quick-panel/usage/summary";

/** Metrics offered for both sources. */
export const USAGE_METRICS: UsageMetric[] = ["tokens", "cost", "requests"];

/** Ranking dimensions in display order. */
export const USAGE_DIMENSIONS: UsageDimension[] = ["model", "provider", "tool"];

/**
 * Dimensions a source can actually rank by.
 *
 * @param source Selected usage domain
 * @return The dimensions offered for that source, model first
 */
export function usageDimensionsFor(source: UsageSource): UsageDimension[] {
  return source === "local" ? ["model", "tool"] : ["model", "provider"];
}

/**
 * Metrics a source can chart.
 *
 * @param source Selected usage domain
 * @return The metrics offered for that source
 */
export function usageMetricsFor(source: UsageSource): UsageMetric[] {
  return source === "local" ? ["tokens", "cost", "requests"] : USAGE_METRICS;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 0;
}

function parseMoney(raw: unknown): UsageAmount | null {
  if (!isRecord(raw)) return null;
  const currency = raw.currency;
  if (currency !== "USD" && currency !== "CNY") return null;
  if (typeof raw.amount !== "number" || !Number.isFinite(raw.amount)) return null;
  return { amount: raw.amount, currency };
}

function parseTotals(raw: unknown): UsageTotals {
  const data = isRecord(raw) ? raw : {};
  return {
    tokens: count(data.tokens),
    input: count(data.input),
    output: count(data.output),
    cached: count(data.cached),
    requests: count(data.requests),
    cost: parseMoney(data.cost),
  };
}

function parseBucket(raw: unknown): UsageBucket | null {
  if (!isRecord(raw) || typeof raw.key !== "string" || !raw.key) return null;
  return { key: raw.key, ...parseTotals(raw) };
}

function parseRankingRow(raw: unknown): UsageRankingRow | null {
  if (!isRecord(raw) || typeof raw.key !== "string" || !raw.key) return null;
  const label = typeof raw.label === "string" && raw.label ? raw.label : raw.key;
  return { key: raw.key, label, ...parseTotals(raw) };
}

function parseRankingRows(raw: unknown): UsageRankingRow[] {
  if (!Array.isArray(raw)) return [];
  const rows: UsageRankingRow[] = [];
  for (const candidate of raw) {
    const row = parseRankingRow(candidate);
    if (row) rows.push(row);
  }
  return rows;
}

function isSource(value: unknown): value is UsageSource {
  return value === "gateway" || value === "local";
}

function isPeriod(value: unknown): value is QuickPanelUsageSnapshot["period"] {
  return value === "day" || value === "week" || value === "month" || value === "year" || value === "all";
}

function isCurrency(value: unknown): value is UsageCurrency {
  return value === "USD" || value === "CNY";
}

/**
 * Validate and normalize a quick panel usage payload.
 *
 * Malformed numeric fields degrade to zero and an unknown cost stays null so an
 * unpriced group is never reported as a free one. A payload without a source or
 * period is rejected outright so the caller can surface an error.
 *
 * @param raw Parsed JSON answer from the usage endpoint
 * @return The normalized snapshot, or null when the payload is unusable
 */
export function parseUsageSnapshot(raw: unknown): QuickPanelUsageSnapshot | null {
  if (!isRecord(raw)) return null;
  if (!isSource(raw.source) || !isPeriod(raw.period)) return null;
  if (!isCurrency(raw.currency)) return null;
  const bucketKind = raw.bucketKind === "hour" ? "hour" : "day";
  const rankings = isRecord(raw.rankings) ? raw.rankings : {};
  const buckets: UsageBucket[] = [];
  if (Array.isArray(raw.buckets)) {
    for (const candidate of raw.buckets) {
      const bucket = parseBucket(candidate);
      if (bucket) buckets.push(bucket);
    }
  }
  const parsedRankings: UsageRankings = {
    model: parseRankingRows(rankings.model),
    provider: parseRankingRows(rankings.provider),
    tool: parseRankingRows(rankings.tool),
  };
  const allowed = usageDimensionsFor(raw.source);
  const dimensions = Array.isArray(raw.dimensions)
    ? raw.dimensions.filter(
        (value): value is UsageDimension =>
          typeof value === "string" && allowed.includes(value as UsageDimension) && parsedRankings[value as UsageDimension].length > 0,
      )
    : allowed.filter((dimension) => parsedRankings[dimension].length > 0);
  return {
    source: raw.source,
    period: raw.period,
    currency: raw.currency,
    bucketKind,
    totals: parseTotals(raw.totals),
    buckets,
    rankings: parsedRankings,
    dimensions,
  };
}
