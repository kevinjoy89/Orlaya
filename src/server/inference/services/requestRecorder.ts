import {
  appendRequestLog,
  saveRequestDetail,
  saveRequestUsage,
  trackPendingRequest,
} from "@/lib/db/index.js";
import type { RequestRecorder } from "engine/utils/requestRecorder.js";

export const requestRecorder: RequestRecorder = {
  trackPendingRequest,
  appendRequestLog,
  saveRequestDetail,
  saveRequestUsage,
};
