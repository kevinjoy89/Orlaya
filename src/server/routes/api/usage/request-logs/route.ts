import { jsonResponse } from "@/server/response";
import { getRecentLogs } from "@/lib/usageDb";

export async function GET() {
  try {
    const logs = await getRecentLogs(200);
    return jsonResponse(logs);
  } catch (error) {
    console.error("[API ERROR] /api/usage/logs failed:", error);
    console.error("[API ERROR] Stack:", error?.stack);
    return jsonResponse({ error: "Failed to fetch logs" }, { status: 500 });
  }
}
