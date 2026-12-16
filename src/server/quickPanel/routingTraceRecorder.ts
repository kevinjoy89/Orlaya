// Per-attempt recorder that feeds the in-memory routing trace.
//
// The routing core reports usage and request details asynchronously, after the
// upstream call settles. Each attempt therefore gets its own recorder bound to
// the attempt position reserved for it, so concurrent attempts can never
// attribute tokens to the wrong row.
import type { RequestRecorder } from "engine/utils/requestRecorder.js";
import { linkRoutingTraceDetail, updateRoutingAttemptUsage } from "./routingTrace.js";

/**
 * Wrap a base recorder so usage and detail callbacks also feed one attempt.
 *
 * @param base Recorder that performs the real persistence work
 * @param requestId Correlation id of the owning request
 * @param attemptIndex 1-based attempt position reserved for this call
 * @return The recorder to hand to the routing core
 */
export function createAttemptTraceRecorder(
  base: RequestRecorder,
  requestId: string,
  attemptIndex: number,
): RequestRecorder {
  return {
    trackPendingRequest(...args) {
      base.trackPendingRequest(...args);
    },
    appendRequestLog(entry) {
      return base.appendRequestLog(entry);
    },
    saveRequestDetail(entry) {
      const detailId = typeof (entry as any)?.id === "string" ? (entry as any).id : "";
      if (detailId) linkRoutingTraceDetail(detailId, requestId);
      return base.saveRequestDetail(entry);
    },
    saveRequestUsage(entry) {
      const tokens = (entry as any)?.tokens;
      if (attemptIndex > 0 && tokens && typeof tokens === "object") {
        updateRoutingAttemptUsage(requestId, attemptIndex, {
          promptTokens: tokens.prompt_tokens ?? tokens.input_tokens,
          completionTokens: tokens.completion_tokens ?? tokens.output_tokens,
        });
      }
      return base.saveRequestUsage(entry);
    },
  };
}
