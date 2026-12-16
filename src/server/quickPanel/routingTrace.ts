// Bounded in-memory store for per-request routing attempt traces.
//
// The store deliberately keeps nothing on disk: a restart starts empty, and
// the oldest trace falls out once the ring reaches its capacity. Only the
// fields declared in the shared trace contract are stored, so a credential,
// request body or raw upstream error can never leak through this path.
import { maskAccountLabel } from "./accountMask.js";
import {
  ROUTING_TRACE_CAPACITY,
  type RoutingAttempt,
  type RoutingAttemptOutcome,
  type RoutingRequestTrace,
} from "@/shared/quickPanel/routingTrace";

export { ROUTING_TRACE_CAPACITY };
export type { RoutingAttempt, RoutingAttemptOutcome, RoutingRequestTrace };

/** Token counters reported once an attempt settles. */
export interface AttemptUsage {
  promptTokens?: number;
  completionTokens?: number;
}

/** Input accepted when one attempt of a request settles. */
export interface AttemptInput {
  model?: string;
  provider?: string;
  account?: string;
  outcome: RoutingAttemptOutcome;
  durationMs?: number;
  promptTokens?: number;
  completionTokens?: number;
}

interface MutableTrace extends RoutingRequestTrace {
  startedMs: number;
  finishedMs: number | null;
}

const traces = new Map<string, MutableTrace>();
const detailToRequest = new Map<string, string>();

/** Largest number of request-detail links kept while correlating recent rows. */
const DETAIL_LINK_CAPACITY = ROUTING_TRACE_CAPACITY * 4;

/** Fields known before an attempt settles. */
export interface AttemptStart {
  model?: string;
  provider?: string;
  account?: string;
}

/** Fields known once an attempt settles. */
export interface AttemptSettlement {
  outcome: RoutingAttemptOutcome;
  durationMs?: number;
  promptTokens?: number;
  completionTokens?: number;
}

function boundedLabel(value: unknown, fallback = "unknown"): string {
  const raw = typeof value === "string" ? value.trim() : "";
  return (raw || fallback).slice(0, 160);
}

function positiveInt(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/**
 * Map an upstream HTTP status to the coarse attempt outcome shown in the panel.
 *
 * @param status Upstream or gateway status code
 * @param aborted Whether the attempt ended because the client disconnected
 * @return The normalized attempt outcome
 */
export function classifyAttemptOutcome(status: number, aborted = false): RoutingAttemptOutcome {
  if (aborted) return "aborted";
  const code = Number(status);
  if (!Number.isFinite(code)) return "error";
  if (code >= 200 && code < 400) return "success";
  if (code === 429) return "rate_limited";
  if (code === 502 || code === 503 || code === 504 || code === 529) return "unavailable";
  if (code === 499) return "aborted";
  return "error";
}

/**
 * Open a trace for one gateway request. A repeated call for the same request
 * keeps the existing trace so a request-level retry appends to one sequence.
 *
 * @param requestId Stable per-request correlation id
 * @param at Wall-clock start time in milliseconds
 */
export function startRoutingTrace(requestId: string, at: number = Date.now()): void {
  if (!requestId) return;
  if (traces.has(requestId)) return;
  // A request that never settles (a hung upstream) must not grow the map
  // without bound: unfinished traces beyond the ring are dropped oldest-first.
  if (traces.size >= ROUTING_TRACE_CAPACITY * 2) {
    const oldest = traces.keys().next();
    if (!oldest.done) traces.delete(oldest.value);
  }
  traces.set(requestId, {
    requestId,
    startedAt: new Date(at).toISOString(),
    finishedAt: null,
    finalStatus: null,
    fallbackCount: 0,
    totalDurationMs: 0,
    availableTokens: 0,
    attempts: [],
    startedMs: at,
    finishedMs: null,
  });
}

/**
 * Reserve the next attempt position of an open trace.
 *
 * The position is allocated before the upstream call starts so a usage record
 * that arrives mid-call still lands on the attempt that produced it.
 *
 * @param requestId Correlation id of the owning request
 * @param input Model, provider and masked-account source of the attempt
 * @return The 1-based attempt position, or 0 when the request has no trace
 */
export function beginRoutingAttempt(requestId: string, input: AttemptStart): number {
  const trace = traces.get(requestId);
  if (!trace) return 0;
  const attempt: RoutingAttempt = {
    index: trace.attempts.length + 1,
    model: boundedLabel(input.model),
    provider: boundedLabel(input.provider),
    account: maskAccountLabel(input.account),
    outcome: "error",
    durationMs: 0,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
  };
  trace.attempts.push(attempt);
  trace.fallbackCount = Math.max(0, trace.attempts.length - 1);
  return attempt.index;
}

/**
 * Fill in the outcome and usage counters of a reserved attempt.
 *
 * @param requestId Correlation id of the owning request
 * @param index 1-based attempt position
 * @param settlement Outcome, duration and optional token counters
 * @return True when the attempt existed and was updated
 */
export function settleRoutingAttempt(
  requestId: string,
  index: number,
  settlement: AttemptSettlement,
): boolean {
  const trace = traces.get(requestId);
  if (!trace) return false;
  const attempt = trace.attempts.find((item) => item.index === index);
  if (!attempt) return false;
  attempt.outcome = settlement.outcome;
  if (settlement.durationMs !== undefined) attempt.durationMs = positiveInt(settlement.durationMs);
  if (settlement.promptTokens !== undefined || settlement.completionTokens !== undefined) {
    const promptTokens = positiveInt(settlement.promptTokens);
    const completionTokens = positiveInt(settlement.completionTokens);
    attempt.promptTokens = promptTokens;
    attempt.completionTokens = completionTokens;
    attempt.totalTokens = promptTokens + completionTokens;
  }
  return true;
}

/**
 * Append one settled attempt to an open trace.
 *
 * @param requestId Correlation id of the owning request
 * @param input Sanitized attempt fields; unknown ids are ignored
 */
export function recordRoutingAttempt(requestId: string, input: AttemptInput): void {
  const index = beginRoutingAttempt(requestId, input);
  if (!index) return;
  settleRoutingAttempt(requestId, index, input);
}

/**
 * Replace the token counters of one attempt once a stream reports usage.
 *
 * @param requestId Correlation id of the owning request
 * @param index 1-based attempt position
 * @param usage Final token counters
 * @return True when the attempt existed and was updated
 */
export function updateRoutingAttemptUsage(requestId: string, index: number, usage: AttemptUsage): boolean {
  const trace = traces.get(requestId);
  if (!trace) return false;
  const attempt = trace.attempts.find((item) => item.index === index);
  if (!attempt) return false;
  const promptTokens = positiveInt(usage.promptTokens);
  const completionTokens = positiveInt(usage.completionTokens);
  attempt.promptTokens = promptTokens;
  attempt.completionTokens = completionTokens;
  attempt.totalTokens = promptTokens + completionTokens;
  return true;
}

/**
 * Finalize a trace and move it into the bounded ring of completed requests.
 *
 * A repeated call keeps the first final status so the settled result cannot be
 * overwritten by a later bookkeeping pass.
 *
 * @param requestId Correlation id of the owning request
 * @param status Final gateway status of the whole request
 * @param at Wall-clock finish time in milliseconds
 */
export function finishRoutingTrace(
  requestId: string,
  status: "success" | "error",
  at: number = Date.now(),
): void {
  const trace = traces.get(requestId);
  if (!trace) return;
  // A request rejected before it reached any upstream attempt has nothing to
  // trace; keeping an empty row would imply an attempt sequence that never ran.
  if (trace.attempts.length === 0) {
    traces.delete(requestId);
    return;
  }
  if (trace.finishedMs !== null) return;
  trace.finishedMs = at;
  trace.finishedAt = new Date(at).toISOString();
  trace.finalStatus = status;
  trace.totalDurationMs = Math.max(0, at - trace.startedMs);
  const lastSuccess = [...trace.attempts].reverse().find((item) => item.outcome === "success");
  trace.availableTokens = lastSuccess ? lastSuccess.totalTokens : 0;
  evictOldestCompleted();
}

function completedInOrder(): MutableTrace[] {
  return [...traces.values()]
    .filter((trace) => trace.finishedMs !== null)
    .sort((a, b) => (a.finishedMs! - b.finishedMs!) || (a.requestId < b.requestId ? -1 : 1));
}

function evictOldestCompleted(): void {
  const completed = completedInOrder();
  const overflow = completed.length - ROUTING_TRACE_CAPACITY;
  for (let i = 0; i < overflow; i += 1) {
    traces.delete(completed[i].requestId);
  }
}

function toPublic(trace: MutableTrace): RoutingRequestTrace {
  // Streaming usage settles after the attempt itself, so the token count is
  // derived on read instead of being frozen at finalization time.
  const lastSuccess = [...trace.attempts].reverse().find((item) => item.outcome === "success");
  return {
    requestId: trace.requestId,
    startedAt: trace.startedAt,
    finishedAt: trace.finishedAt,
    finalStatus: trace.finalStatus,
    fallbackCount: trace.fallbackCount,
    totalDurationMs: trace.totalDurationMs,
    availableTokens: lastSuccess ? lastSuccess.totalTokens : 0,
    attempts: trace.attempts.map((attempt) => ({ ...attempt })),
  };
}

/**
 * Read one trace.
 *
 * @param requestId Correlation id of the request
 * @return The trace, or null when no trace exists for that request
 */
export function getRoutingTrace(requestId: string): RoutingRequestTrace | null {
  const trace = traces.get(requestId);
  return trace ? toPublic(trace) : null;
}

/**
 * Read several traces, skipping ids that have no trace.
 *
 * @param requestIds Correlation ids of the requests
 * @return Every trace that exists, in the requested order
 */
export function getRoutingTraces(requestIds: readonly string[]): RoutingRequestTrace[] {
  const result: RoutingRequestTrace[] = [];
  for (const requestId of requestIds) {
    const trace = requestId ? traces.get(requestId) : undefined;
    if (trace) result.push(toPublic(trace));
  }
  return result;
}

/**
 * List the completed traces, newest first.
 *
 * Only finalized requests are listed: an in-flight request has no final
 * status yet, so it belongs to the in-flight section instead of the history.
 *
 * @return Every completed trace, newest first
 */
export function listRoutingTraces(): RoutingRequestTrace[] {
  return completedInOrder()
    .reverse()
    .map((trace) => toPublic(trace));
}

/**
 * Drop a trace without finalizing it, used when a request never reaches the
 * routing core (rejected before any attempt).
 *
 * @param requestId Correlation id of the request
 */
export function discardRoutingTrace(requestId: string): void {
  traces.delete(requestId);
}

/**
 * Remember which request a persisted request-detail row belongs to.
 *
 * The recent-request feed links a row to its trace by the detail id that the
 * routing core generated, so the mapping lives in memory only and is dropped
 * with the trace ring.
 *
 * @param detailId Request-detail id generated by the routing core
 * @param requestId Correlation id of the owning request
 */
export function linkRoutingTraceDetail(detailId: string, requestId: string): void {
  if (!detailId || !requestId || !traces.has(requestId)) return;
  detailToRequest.set(detailId, requestId);
  while (detailToRequest.size > DETAIL_LINK_CAPACITY) {
    const oldest = detailToRequest.keys().next();
    if (oldest.done) break;
    detailToRequest.delete(oldest.value);
  }
}

/**
 * Resolve the trace id behind a persisted request-detail row.
 *
 * @param detailId Request-detail id of the row
 * @return The request id, or null when that row has no in-memory trace
 */
export function getRoutingTraceIdForDetail(detailId: string): string | null {
  if (!detailId) return null;
  const requestId = detailToRequest.get(detailId);
  if (!requestId) return null;
  return traces.has(requestId) ? requestId : null;
}

/** Test-only helpers. */
export const __test__ = {
  reset(): void {
    traces.clear();
    detailToRequest.clear();
  },
  updateAttemptUsage: updateRoutingAttemptUsage,
  size(): number {
    return traces.size;
  },
  requestIds(): string[] {
    return [...traces.keys()];
  },
};
