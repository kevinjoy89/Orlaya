// Shared contract for the quick panel routing observation feed.
//
// Only summary fields that are safe to show in the restricted quick panel
// window belong here: no request bodies, credentials, API keys or raw errors.

export type RoutingPeriodKey = "day" | "week" | "month" | "year" | "all";
export type RoutingPeriodMode = "calendar" | "rolling";
export type RoutingRequestStatus = "success" | "error";

export type {
  RoutingAttempt,
  RoutingAttemptOutcome,
  RoutingRequestTrace,
} from "./routingTrace";

/** Finalized request outcomes within one explicit statistics period. */
export interface RoutingPeriodStats {
  period: RoutingPeriodKey;
  mode: RoutingPeriodMode;
  startMs: number | null;
  endMs: number | null;
  successCount: number;
  failureCount: number;
  /** Current finalized error streak, absent on older gateways */
  consecutiveFailures?: number;
  totalCount: number;
  /** Final success ratio (0..1); null when the period has no requests yet. */
  successRate: number | null;
}

/** Requests currently in flight, grouped by model, provider and masked account. */
export interface RoutingActiveRequest {
  model: string;
  provider: string;
  account: string;
  count: number;
}

/** One recent observed request, already trimmed and masked by the gateway. */
export interface RoutingRecentRequest {
  id: string;
  /** Correlation id of the attempt trace; null when no trace was recorded. */
  traceId: string | null;
  timestamp: string;
  model: string;
  provider: string;
  status: RoutingRequestStatus;
  durationMs: number | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  account: string;
  /**
   * Attempts this request actually made. Null when the gateway recorded no
   * trace for it, which is different from a request that made one attempt.
   */
  trace: import("./routingTrace").RoutingRequestTrace | null;
}

export interface RoutingGatewayInfo {
  port: number;
  apiBaseUrl: string;
}

export interface QuickPanelRoutingSnapshot {
  gateway: RoutingGatewayInfo;
  observedAt: string;
  inFlight: {
    total: number;
    requests: RoutingActiveRequest[];
  };
  period: RoutingPeriodStats;
  recent: RoutingRecentRequest[];
}

export const QUICK_PANEL_ROUTING_SUMMARY_PATH = "/api/quick-panel/routing/summary";
export const QUICK_PANEL_ROUTING_STREAM_PATH = "/api/quick-panel/routing/stream";
export const QUICK_PANEL_ROUTING_DEFAULT_PERIOD: RoutingPeriodKey = "day";
export const QUICK_PANEL_ROUTING_DEFAULT_LIMIT = 10;
export const QUICK_PANEL_ROUTING_MAX_LIMIT = 20;

/**
 * Validate that an arbitrary parsed JSON value looks like a routing snapshot.
 *
 * @param value Candidate message payload from the SSE stream or summary route
 * @return True when the payload has the documented snapshot shape
 */
export function isRoutingSnapshot(value: unknown): value is QuickPanelRoutingSnapshot {
  if (!value || typeof value !== "object") return false;
  const snapshot = value as any;
  if (!snapshot.gateway || typeof snapshot.gateway.port !== "number" || typeof snapshot.gateway.apiBaseUrl !== "string") {
    return false;
  }
  if (!snapshot.period || typeof snapshot.period.period !== "string") return false;
  if (!snapshot.inFlight || typeof snapshot.inFlight.total !== "number" || !Array.isArray(snapshot.inFlight.requests)) {
    return false;
  }
  return Array.isArray(snapshot.recent);
}
