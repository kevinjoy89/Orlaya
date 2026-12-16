// Request-scoped routing trace context.
//
// The gateway handler opens one trace per inference request. Routing helpers
// read the active request id from this async context instead of threading a
// parameter through every function, so the standalone engine stays unaware of
// the trace store and concurrent requests never share a sequence.
import { AsyncLocalStorage } from "node:async_hooks";

const storage = new AsyncLocalStorage<{ requestId: string }>();

/**
 * Run a callback inside one request trace context.
 *
 * @param requestId Correlation id of the gateway request
 * @param run Work that belongs to that request
 * @return Whatever the callback returns
 */
export function runWithRoutingTrace<T>(requestId: string, run: () => T): T {
  return storage.run({ requestId }, run);
}

/**
 * Read the active request id.
 *
 * @return The request id, or null outside a traced gateway request
 */
export function currentRoutingRequestId(): string | null {
  return storage.getStore()?.requestId ?? null;
}
