// Gateway request recorder with routing-trace attribution.
//
// The routing core receives this single recorder object, so its identity stays
// stable for every caller and test. The recorder additionally feeds the
// in-memory attempt trace of the request that is active in the async trace
// context: usage and request-detail callbacks are attributed to the attempt in
// flight instead of the whole request.
import {
  appendRequestLog,
  saveRequestDetail,
  saveRequestUsage,
  trackPendingRequest,
} from "@/lib/db/index.js";
import type { RequestRecorder } from "engine/utils/requestRecorder.js";
import { currentRoutingAttemptIndex, currentRoutingRequestId } from "@/server/quickPanel/routingTraceContext.js";
import { linkRoutingTraceDetail, updateRoutingAttemptUsage } from "@/server/quickPanel/routingTrace.js";

export const requestRecorder: RequestRecorder = {
  trackPendingRequest,
  appendRequestLog,
  saveRequestDetail(entry) {
    const requestId = currentRoutingRequestId();
    const detailId = typeof (entry as any)?.id === "string" ? (entry as any).id : "";
    if (requestId && detailId) linkRoutingTraceDetail(detailId, requestId);
    return saveRequestDetail(entry);
  },
  saveRequestUsage(entry) {
    const requestId = currentRoutingRequestId();
    const attemptIndex = currentRoutingAttemptIndex();
    const tokens = (entry as any)?.tokens;
    if (requestId && attemptIndex > 0 && tokens && typeof tokens === "object") {
      updateRoutingAttemptUsage(requestId, attemptIndex, {
        promptTokens: tokens.prompt_tokens ?? tokens.input_tokens,
        completionTokens: tokens.completion_tokens ?? tokens.output_tokens,
      });
    }
    return saveRequestUsage(entry);
  },
};
