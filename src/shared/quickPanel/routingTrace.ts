// Shared contract for the per-request routing attempt trace.
//
// One trace belongs to exactly one gateway inference request and lists the
// attempts that request actually made. Every field here is safe to render in
// the restricted quick panel window: masked accounts only, no request or
// response bodies, no credentials and no raw upstream error text.

export type RoutingAttemptOutcome =
  | "success"
  | "rate_limited"
  | "unavailable"
  | "error"
  | "aborted";

/** One upstream attempt made while serving a single gateway request. */
export interface RoutingAttempt {
  /** 1-based position in the attempt sequence of this request. */
  index: number;
  model: string;
  provider: string;
  /** Account label already masked by the gateway. */
  account: string;
  outcome: RoutingAttemptOutcome;
  durationMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/** Final result of one gateway request together with its attempt sequence. */
export interface RoutingRequestTrace {
  requestId: string;
  startedAt: string;
  finishedAt: string | null;
  finalStatus: "success" | "error" | null;
  /** Number of fallbacks, i.e. attempts beyond the first one. */
  fallbackCount: number;
  /** Wall-clock duration of the whole request, including retry waits. */
  totalDurationMs: number;
  /** Tokens reported by the last successful attempt. */
  availableTokens: number;
  attempts: RoutingAttempt[];
}

/** Largest number of completed request traces kept in memory. */
export const ROUTING_TRACE_CAPACITY = 100;
