// Sanitized routing observation snapshot for the restricted quick panel.
//
// The provider trims and masks every field here: the quick panel never sees
// request or response bodies, credentials, API keys, raw error text or an
// unmasked account label. Recent rows reuse the usage records and request
// details; in-flight rows reuse the same pending map that feeds the realtime
// usage stream.
import {
  getActiveRequests,
  getRoutingOutcomeSummary,
  getBufferedRequestDetails,
} from "@/lib/db/index.js";
import { getAdapter } from "@/lib/db/driver.js";
import { USAGE_PERIODS, type UsagePeriod } from "@/lib/usagePeriod";
import {
  QUICK_PANEL_ROUTING_DEFAULT_LIMIT,
  QUICK_PANEL_ROUTING_DEFAULT_PERIOD,
  QUICK_PANEL_ROUTING_MAX_LIMIT,
  type QuickPanelRoutingSnapshot,
  type RoutingActiveRequest,
  type RoutingRecentRequest,
  type RoutingRequestStatus,
} from "@/shared/quickPanel/routing";
import { maskAccountLabel } from "./accountMask.js";
import {
  getRoutingTrace,
  getRoutingTraceIdForDetail,
  listRoutingTraces,
  type RoutingRequestTrace,
} from "./routingTrace.js";

export { maskAccountLabel };

export interface ParsedRoutingQuery {
  ok: boolean;
  period?: UsagePeriod;
  limit?: number;
  error?: string;
}

/**
 * Parse the period and row limit accepted by the routing endpoints.
 *
 * @param searchParams Raw query parameters of the request
 * @return The validated period/limit or a client-facing validation error
 */
export function parseRoutingQuery(searchParams: URLSearchParams): ParsedRoutingQuery {
  const periodRaw = searchParams.get("period") ?? QUICK_PANEL_ROUTING_DEFAULT_PERIOD;
  if (!USAGE_PERIODS.includes(periodRaw as UsagePeriod)) return { ok: false, error: "Invalid period" };

  const limitRaw = searchParams.get("limit");
  if (limitRaw === null) return { ok: true, period: periodRaw as UsagePeriod, limit: QUICK_PANEL_ROUTING_DEFAULT_LIMIT };
  if (!/^\d+$/.test(limitRaw)) return { ok: false, error: "Invalid limit" };
  const limit = Number(limitRaw);
  if (limit < 1 || limit > QUICK_PANEL_ROUTING_MAX_LIMIT) return { ok: false, error: "Invalid limit" };
  return { ok: true, period: periodRaw as UsagePeriod, limit };
}

/**
 * Derive the actual loopback port and the copyable API base URL from the
 * request origin. A non-loopback Host header never reaches the copied text.
 *
 * @param requestUrl URL of the incoming summary or stream request
 * @return The gateway port and its key-free OpenAI-compatible base URL
 */
export function gatewayAddressFromUrl(requestUrl: string | URL): { port: number; apiBaseUrl: string } {
  const url = typeof requestUrl === "string" ? new URL(requestUrl) : requestUrl;
  const port = url.port ? Number(url.port) : url.protocol === "https:" ? 443 : 80;
  const hostname = url.hostname;
  const loopback = hostname === "127.0.0.1" || hostname === "localhost" || hostname === "[::1]" || hostname === "::1";
  const host = loopback ? hostname : "127.0.0.1";
  return { port, apiBaseUrl: `${url.protocol}//${host}:${port}/v1` };
}

function boundedLabel(value: unknown): string {
  const raw = typeof value === "string" ? value.trim() : "";
  return (raw || "unknown").slice(0, 160);
}

function positiveInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function normalizeStatus(...candidates: unknown[]): RoutingRequestStatus {
  for (const candidate of candidates) {
    if (candidate === undefined || candidate === null || candidate === "") continue;
    const value = String(candidate).trim().toLowerCase();
    if (!value) continue;
    if (value.includes("error") || value.includes("fail") || value.includes("cancel") || value.includes("abort")) {
      return "error";
    }
    return "success";
  }
  return "success";
}

async function loadConnectionLabels(): Promise<Record<string, string>> {
  try {
    const db = await getAdapter();
    const rows = db.all(`SELECT id, name, email FROM providerConnections`);
    const map: Record<string, string> = {};
    for (const row of rows) {
      if (row.id) map[row.id] = row.name || row.email || row.id;
    }
    return map;
  } catch {
    return {};
  }
}

function accountFor(connectionId: unknown, labels: Record<string, string>): string {
  if (typeof connectionId !== "string" || !connectionId) return "";
  return maskAccountLabel(labels[connectionId] || connectionId);
}

/**
 * Look up the in-memory attempt trace of one request-detail row.
 *
 * @param detailId Request-detail id of the row
 * @return The trace and its request id, or nulls when the row has no trace
 */
function traceForDetail(detailId: string): { traceId: string | null; trace: RoutingRequestTrace | null } {
  const requestId = getRoutingTraceIdForDetail(detailId);
  if (!requestId) return { traceId: null, trace: null };
  const trace = getRoutingTrace(requestId);
  return trace ? { traceId: requestId, trace } : { traceId: null, trace: null };
}

function fromDetail(detail: any, labels: Record<string, string>, idFallback: string): RoutingRecentRequest | null {
  const timestamp = typeof detail?.timestamp === "string" ? detail.timestamp : "";
  if (!timestamp) return null;
  const tokens = detail?.tokens && typeof detail.tokens === "object" ? detail.tokens : {};
  const promptTokens = positiveInt(tokens.prompt_tokens ?? tokens.input_tokens);
  const completionTokens = positiveInt(tokens.completion_tokens ?? tokens.output_tokens);
  const totalRaw = Number(detail?.latency?.total);
  const durationMs = Number.isFinite(totalRaw) && totalRaw > 0 ? Math.round(totalRaw) : null;
  const id = typeof detail?.id === "string" && detail.id ? detail.id : idFallback;
  const { traceId, trace } = traceForDetail(id);
  return {
    id,
    traceId,
    trace,
    timestamp,
    model: boundedLabel(detail?.model),
    provider: boundedLabel(detail?.provider),
    status: normalizeStatus(detail?.status),
    durationMs,
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    account: accountFor(detail?.connectionId, labels),
  };
}

/**
 * Build the recent row of a traced request that never reached the persisted
 * request-detail table (observability disabled, or the detail still buffered).
 *
 * @param trace Completed trace of the request
 * @return The recent row derived from the trace itself
 */
function fromTrace(trace: RoutingRequestTrace): RoutingRecentRequest {
  const last = trace.attempts[trace.attempts.length - 1];
  const lastSuccess = [...trace.attempts].reverse().find((attempt) => attempt.outcome === "success");
  const promptTokens = lastSuccess?.promptTokens ?? 0;
  const completionTokens = lastSuccess?.completionTokens ?? 0;
  return {
    id: `trace-${trace.requestId}`,
    traceId: trace.requestId,
    trace,
    timestamp: trace.finishedAt ?? trace.startedAt,
    model: boundedLabel(last?.model),
    provider: boundedLabel(last?.provider),
    status: trace.finalStatus === "error" ? "error" : "success",
    durationMs: trace.totalDurationMs > 0 ? trace.totalDurationMs : null,
    promptTokens,
    completionTokens,
    totalTokens: promptTokens + completionTokens,
    account: last?.account ?? maskAccountLabel(""),
  };
}

/**
 * Load recent request summaries from persisted request details, details still
 * waiting in the batch buffer and usage records that have no detail link.
 *
 * @param limit Maximum number of rows to return
 * @return Newest-first, masked and body-free request summaries
 */
export async function getRecentRoutingRequests(limit: number): Promise<RoutingRecentRequest[]> {
  const db = await getAdapter();
  const labels = await loadConnectionLabels();
  const window = Math.max(limit * 2, limit);

  const persistedRows = db.all(
    `SELECT data FROM requestDetails ORDER BY timestamp DESC, id DESC LIMIT ?`,
    [window],
  ) as Array<{ data: string }>;
  const buffered = getBufferedRequestDetails();
  const detailById = new Map<string, any>();
  for (const row of persistedRows) {
    try {
      const parsed = JSON.parse(row.data);
      if (parsed && typeof parsed === "object") {
        const key = typeof parsed.id === "string" && parsed.id ? parsed.id : JSON.stringify(parsed.timestamp);
        detailById.set(key, parsed);
      }
    } catch {
      // A malformed historical detail must not break the panel feed
    }
  }
  for (const detail of buffered) {
    if (!detail || typeof detail !== "object") continue;
    const key = typeof (detail as any).id === "string" && (detail as any).id
      ? (detail as any).id
      : JSON.stringify((detail as any).timestamp);
    detailById.set(key, detail);
  }

  const detailIds = new Set(detailById.keys());
  const merged: RoutingRecentRequest[] = [];
  for (const [key, detail] of detailById) {
    const row = fromDetail(detail, labels, `detail-${key}`);
    if (row) merged.push(row);
  }

  const usageRows = db.all(
    `SELECT id, timestamp, provider, model, connectionId, status, promptTokens, completionTokens, requestDetailId, meta
     FROM usageHistory ORDER BY id DESC LIMIT ?`,
    [window],
  ) as Array<Record<string, any>>;
  for (const row of usageRows) {
    if (row.requestDetailId && detailIds.has(row.requestDetailId)) continue;
    const timestamp = typeof row.timestamp === "string" ? row.timestamp : "";
    if (!timestamp) continue;
    const promptTokens = positiveInt(row.promptTokens);
    const completionTokens = positiveInt(row.completionTokens);
    let durationMs: number | null = null;
    if (typeof row.meta === "string" && row.meta) {
      try {
        const meta = JSON.parse(row.meta);
        const rawDuration = Number(meta?.durationMs);
        if (Number.isFinite(rawDuration) && rawDuration > 0) durationMs = Math.round(rawDuration);
      } catch {
        // A malformed meta blob only loses the optional duration
      }
    }
    merged.push({
      id: `usage-${row.id}`,
      traceId: null,
      trace: null,
      timestamp,
      model: boundedLabel(row.model),
      provider: boundedLabel(row.provider),
      status: normalizeStatus(row.status),
      durationMs,
      promptTokens,
      completionTokens,
      totalTokens: promptTokens + completionTokens,
      account: accountFor(row.connectionId, labels),
    });
  }

  merged.sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
  const persisted = merged.slice(0, limit);
  // Requests whose detail never reached the table still have an in-memory
  // summary; they are appended in time order without overriding a persisted row.
  const persistedTraceIds = new Set(persisted.map((row) => row.traceId).filter(Boolean) as string[]);
  const memoryOnly = listRoutingTraces()
    .filter((trace) => !persistedTraceIds.has(trace.requestId))
    .map(fromTrace);
  const combined = [...persisted, ...memoryOnly];
  combined.sort((a, b) => (a.timestamp < b.timestamp ? 1 : a.timestamp > b.timestamp ? -1 : 0));
  // One request can persist several details (a failed attempt and the final
  // one). The trace belongs to the newest row only, so an older row of the same
  // request keeps its summary without repeating the whole attempt sequence.
  const claimedTraces = new Set<string>();
  const deduped = combined.slice(0, limit).map((row) => {
    if (!row.traceId) return row;
    if (claimedTraces.has(row.traceId)) return { ...row, traceId: null, trace: null };
    claimedTraces.add(row.traceId);
    return row;
  });
  return deduped;
}

async function loadActiveRequests(): Promise<{ total: number; requests: RoutingActiveRequest[] }> {
  try {
    const active = await getActiveRequests();
    const requests: RoutingActiveRequest[] = [];
    for (const item of active?.activeRequests || []) {
      const count = positiveInt((item as any).count);
      if (count <= 0) continue;
      requests.push({
        model: boundedLabel((item as any).model),
        provider: boundedLabel((item as any).provider),
        account: maskAccountLabel((item as any).account),
        count,
      });
    }
    return { total: requests.reduce((sum, item) => sum + item.count, 0), requests };
  } catch {
    return { total: 0, requests: [] };
  }
}

/**
 * Build one complete, sanitized routing snapshot for the quick panel.
 *
 * @param options Request URL for the gateway address, chosen period and row limit, and an injectable clock
 * @return The snapshot consumed by both the JSON summary and the SSE stream
 */
export async function buildQuickPanelRoutingSnapshot(options: {
  requestUrl: string | URL;
  period?: string;
  limit?: number;
  now?: number;
}): Promise<QuickPanelRoutingSnapshot> {
  const now = options.now ?? Date.now();
  const period = options.period ?? QUICK_PANEL_ROUTING_DEFAULT_PERIOD;
  const limit = Math.min(
    Math.max(Math.floor(options.limit ?? QUICK_PANEL_ROUTING_DEFAULT_LIMIT), 1),
    QUICK_PANEL_ROUTING_MAX_LIMIT,
  );
  const [periodStats, recent, inFlight] = await Promise.all([
    getRoutingOutcomeSummary(period, now),
    getRecentRoutingRequests(limit),
    loadActiveRequests(),
  ]);
  return {
    gateway: gatewayAddressFromUrl(options.requestUrl),
    observedAt: new Date(now).toISOString(),
    inFlight,
    period: periodStats,
    recent,
  };
}
