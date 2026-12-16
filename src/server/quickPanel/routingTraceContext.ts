// Request-scoped routing trace context.
//
// The gateway handler opens one trace per inference request. Routing helpers
// read the active request id from this async context instead of threading a
// parameter through every function, so the standalone engine stays unaware of
// the trace store and concurrent requests never share a sequence.
import { AsyncLocalStorage } from "node:async_hooks";

interface TraceScope {
  requestId: string;
  /** 1-based attempt whose upstream call is in flight, 0 when none. */
  attemptIndex: number;
}

const storage = new AsyncLocalStorage<TraceScope>();

/**
 * Run a callback inside one request trace context.
 *
 * @param requestId Correlation id of the gateway request
 * @param run Work that belongs to that request
 * @return Whatever the callback returns
 */
export function runWithRoutingTrace<T>(requestId: string, run: () => T): T {
  return storage.run({ requestId, attemptIndex: 0 }, run);
}

/**
 * Run one upstream attempt inside the active request trace.
 *
 * @param attemptIndex 1-based attempt position reserved by the caller
 * @param run The upstream call of that attempt
 * @return Whatever the callback returns
 */
export function withRoutingAttempt<T>(attemptIndex: number, run: () => T): T {
  const current = storage.getStore();
  if (!current) return run();
  return storage.run({ requestId: current.requestId, attemptIndex }, run);
}

/**
 * Read the active request id.
 *
 * @return The request id, or null outside a traced gateway request
 */
export function currentRoutingRequestId(): string | null {
  return storage.getStore()?.requestId ?? null;
}

/**
 * Read the attempt position whose upstream call is in flight.
 *
 * @return The 1-based attempt position, or 0 when no attempt is in flight
 */
export function currentRoutingAttemptIndex(): number {
  return storage.getStore()?.attemptIndex ?? 0;
}
