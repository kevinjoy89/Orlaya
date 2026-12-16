import { jsonResponse } from "@/server/response";
import { buildQuickPanelRoutingSnapshot, parseRoutingQuery } from "@/server/quickPanel/routingSummary";

const NO_STORE = { "Cache-Control": "no-store" };

/**
 * GET /api/quick-panel/routing/summary
 * Returns the sanitized routing snapshot for the restricted quick panel.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const url = new URL(request.url);
    const parsed = parseRoutingQuery(url.searchParams);
    if (!parsed.ok) {
      return jsonResponse({ error: parsed.error }, { status: 400, headers: NO_STORE });
    }
    const snapshot = await buildQuickPanelRoutingSnapshot({
      requestUrl: url,
      period: parsed.period,
      limit: parsed.limit,
    });
    return jsonResponse(snapshot, { headers: NO_STORE });
  } catch (error) {
    console.error("[API] Failed to fetch quick panel routing summary:", error);
    return jsonResponse(
      { error: "Failed to fetch routing summary" },
      { status: 500, headers: NO_STORE },
    );
  }
}
