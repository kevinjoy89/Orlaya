import { jsonResponse, NO_STORE_HEADERS } from "@/server/response";
import { buildQuickPanelUsageSnapshot, parseUsageQuery } from "@/server/quickPanel/usageSummary";

/**
 * GET /api/quick-panel/usage/summary
 * Returns the sanitized usage aggregate for the restricted quick panel.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = parseUsageQuery(url.searchParams);
    if (!parsed.ok || !parsed.query) {
      return jsonResponse({ error: parsed.error }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const snapshot = await buildQuickPanelUsageSnapshot(parsed.query);
    return jsonResponse(snapshot, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to fetch quick panel usage summary:", error);
    return jsonResponse(
      { error: "Failed to fetch usage summary" },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
