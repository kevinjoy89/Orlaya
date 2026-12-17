import { jsonResponse, NO_STORE_HEADERS } from "@/server/response";
import { buildTrayMetric, parseTrayMetricQuery, writeWatchScope } from "@/server/quickPanel/trayMetric";

/**
 * GET /api/quick-panel/tray/metric
 * Returns the sanitized menu bar value for one metric, period and source.
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const { searchParams } = new URL(request.url);
    const query = {
      metric: searchParams.get("metric") ?? "tokens",
      period: searchParams.get("period") ?? "day",
      source: searchParams.get("source") ?? "gateway",
    };
    const parsed = parseTrayMetricQuery(query);
    if (!parsed.ok) {
      return jsonResponse({ error: parsed.error }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const value = await buildTrayMetric(query);
    return jsonResponse(value, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to build the tray metric:", error);
    return jsonResponse(
      { error: "Failed to build the tray metric" },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}

/**
 * PUT /api/quick-panel/tray/metric
 * Publishes the quota scope snapshot the menu bar reduces to one percentage.
 */
export async function PUT(request: Request): Promise<Response> {
  try {
    const body = await request.json().catch(() => null);
    const entries = body && typeof body === "object" ? (body as { entries?: unknown }).entries : null;
    if (!Array.isArray(entries)) {
      return jsonResponse({ error: "entries must be an array" }, { status: 400, headers: NO_STORE_HEADERS });
    }
    const stored = await writeWatchScope(entries);
    return jsonResponse({ ok: true, stored }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.error("[API] Failed to publish the tray quota scope:", error);
    return jsonResponse(
      { error: "Failed to publish the tray quota scope" },
      { status: 500, headers: NO_STORE_HEADERS },
    );
  }
}
