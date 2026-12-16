// Final-outcome observer for routed gateway requests.
//
// The outcome ledger counts one final gateway response per inference request.
// It sits after route dispatch, so account/model fallbacks that recover are
// counted once as a success and intermediate failed attempts are never
// recorded as final failures.
import { recordRoutingOutcome, type RoutingOutcome } from "@/lib/db/index.js";

const NON_ROUTED_V1_PATHS = ["/api/v1/models", "/api/v1/messages/count_tokens"];

/**
 * Whether a matched gateway route performs a routed inference request.
 *
 * @param method HTTP method of the request
 * @param appPath Rewritten application route path
 * @return True for routed POST inference endpoints
 */
export function isRoutedInferenceRequest(method: string, appPath: string): boolean {
  if (String(method || "").toUpperCase() !== "POST") return false;
  if (!appPath) return false;
  for (const excluded of NON_ROUTED_V1_PATHS) {
    if (appPath === excluded || appPath.startsWith(`${excluded}/`)) return false;
  }
  if (appPath.startsWith("/api/v1/")) return true;
  return appPath.startsWith("/api/v1beta/models/");
}

/**
 * Map the final gateway HTTP status to a coarse routing outcome.
 *
 * @param status Final response status code
 * @return "success" for 2xx/3xx, otherwise "error"
 */
export function classifyRoutingOutcome(status: number): RoutingOutcome {
  return status >= 200 && status < 400 ? "success" : "error";
}

/**
 * Persist the outcome of a finalized gateway response.
 *
 * @param response Final response returned by the routed handler
 * @param at Timestamp of the final response, injectable for tests
 * @return Resolves once the outcome row is stored
 */
export async function recordRoutedResponse(response: Response, at: Date = new Date()): Promise<void> {
  const status = Number(response?.status);
  await recordRoutingOutcome(classifyRoutingOutcome(status), at);
}
