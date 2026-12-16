// Usage overview data model shared by the quick panel store and page
//
// The two usage domains are mutually exclusive: the quick panel reads one
// tray-summary endpoint at a time and never adds gateway and local numbers

export type OverviewSource = "gateway" | "local";
export type OverviewPeriod = "day" | "week" | "month" | "year" | "all";

export interface TraySelection {
  source: OverviewSource;
  period: OverviewPeriod;
}

/** One aggregated tray-summary bucket as consumed by the overview */
export interface TrayBucket {
  /** Total tokens, always prompt + completion with cached included once */
  tokens: number;
  requests: number;
  prompt: number;
  completion: number;
  cached: number;
  /** Failed requests for gateway data; null when the metric is unavailable */
  errors: number | null;
}

export type TraySummary = Record<OverviewPeriod, TrayBucket>;

export interface OverviewMetrics {
  tokens: number;
  input: number;
  output: number;
  cached: number;
  requests: number;
  errors: number | null;
  cacheHitRate: number | null;
  hasData: boolean;
  zeroFailures: boolean;
}

export const OVERVIEW_SOURCES: OverviewSource[] = ["gateway", "local"];
export const OVERVIEW_PERIODS: OverviewPeriod[] = ["day", "week", "month", "year", "all"];

export const DEFAULT_TRAY_SELECTION: TraySelection = { source: "gateway", period: "day" };

const SUMMARY_ENDPOINTS: Record<OverviewSource, string> = {
  gateway: "/api/usage/tray-summary",
  local: "/api/agent-usage/tray-summary",
};

/**
 * @param source Usage domain selected in the overview
 * @return The tray-summary endpoint for that source only
 */
export function summaryEndpoint(source: OverviewSource): string {
  return SUMMARY_ENDPOINTS[source];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * @param value Arbitrary value
 * @return Whether the value is a supported usage source
 */
export function isOverviewSource(value: unknown): value is OverviewSource {
  return value === "gateway" || value === "local";
}

/**
 * @param value Arbitrary value
 * @return Whether the value is a supported overview period
 */
export function isOverviewPeriod(value: unknown): value is OverviewPeriod {
  return typeof value === "string" && (OVERVIEW_PERIODS as string[]).includes(value);
}

function nonNegative(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;
}

function parseBucket(raw: unknown): TrayBucket {
  const data = isRecord(raw) ? raw : {};
  const prompt = nonNegative(data.prompt);
  const completion = nonNegative(data.completion);
  const cached = nonNegative(data.cached);
  const requests = nonNegative(data.requests);
  const errors =
    typeof data.errors === "number" && Number.isFinite(data.errors) && data.errors >= 0
      ? data.errors
      : null;
  // Tokens are always recomputed so cache-inclusive input is never double counted
  return { tokens: prompt + completion, requests, prompt, completion, cached, errors };
}

/**
 * Validate and normalize a tray-summary payload
 *
 * Missing periods and missing metrics degrade to zero values, while a payload
 * that is not a summary at all is rejected so callers can surface an error
 *
 * @param raw Parsed JSON answer from a tray-summary endpoint
 * @return The normalized summary, or null when the payload is unusable
 */
export function parseTraySummary(raw: unknown): TraySummary | null {
  if (!isRecord(raw)) return null;
  if (!OVERVIEW_PERIODS.some((period) => isRecord(raw[period]))) return null;
  return {
    day: parseBucket(raw.day),
    week: parseBucket(raw.week),
    month: parseBucket(raw.month),
    year: parseBucket(raw.year),
    all: parseBucket(raw.all),
  };
}

function emptyMetrics(): OverviewMetrics {
  return {
    tokens: 0,
    input: 0,
    output: 0,
    cached: 0,
    requests: 0,
    errors: null,
    cacheHitRate: null,
    hasData: false,
    zeroFailures: false,
  };
}

/**
 * Derive the headline overview metrics for one source and period
 *
 * @param summary The summary fetched for the current source, if any
 * @param source The selected usage domain
 * @param period The selected period
 * @return Display-ready metrics; failure data is only taken from gateway buckets
 */
export function computeOverviewMetrics(
  summary: TraySummary | null | undefined,
  source: OverviewSource,
  period: OverviewPeriod,
): OverviewMetrics {
  const bucket = summary?.[period];
  if (!bucket) return emptyMetrics();
  const prompt = nonNegative(bucket.prompt);
  const completion = nonNegative(bucket.completion);
  const cached = nonNegative(bucket.cached);
  const requests = nonNegative(bucket.requests);
  const tokens = prompt + completion;
  const errors =
    source === "gateway" && typeof bucket.errors === "number" && Number.isFinite(bucket.errors)
      ? bucket.errors
      : null;
  const cacheHitRate = prompt > 0 ? (cached / prompt) * 100 : null;
  return {
    tokens,
    input: prompt,
    output: completion,
    cached,
    requests,
    errors,
    cacheHitRate,
    hasData: requests > 0 || tokens > 0 || (errors ?? 0) > 0,
    zeroFailures: errors === 0,
  };
}

/**
 * @param rate Cache hit percentage or null when input tokens are unavailable
 * @return The formatted percentage, or an em dash when unknown
 */
export function formatCacheHitRate(rate: number | null | undefined): string {
  return typeof rate === "number" && Number.isFinite(rate) ? `${rate.toFixed(1)}%` : "—";
}

/**
 * Normalize the tray defaults read from the shell bridge
 *
 * @param raw Raw shell answer; invalid fields fall back independently
 * @return A valid source and period selection
 */
export function normalizeTrayDefaults(raw: unknown): TraySelection {
  const data = isRecord(raw) ? raw : {};
  return {
    source: isOverviewSource(data.source) ? data.source : DEFAULT_TRAY_SELECTION.source,
    period: isOverviewPeriod(data.period) ? data.period : DEFAULT_TRAY_SELECTION.period,
  };
}

/**
 * Fetch and validate the tray summary of exactly one source
 *
 * @param source Usage domain to request
 * @param fetchImpl Fetch implementation, injectable for tests
 * @param signal Optional abort signal for a superseded request
 * @return The normalized summary
 * @throws When the request fails or the payload is not a tray summary
 */
export async function fetchTraySummary(
  source: OverviewSource,
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<TraySummary> {
  const response = await fetchImpl(summaryEndpoint(source), {
    cache: "no-store",
    credentials: "same-origin",
    headers: { accept: "application/json" },
    signal,
  });
  if (!response.ok) {
    throw new Error(`Usage summary request failed (${response.status})`);
  }
  const payload = await response.json();
  const parsed = parseTraySummary(payload);
  if (!parsed) throw new Error(`Invalid usage summary for ${source}`);
  return parsed;
}
