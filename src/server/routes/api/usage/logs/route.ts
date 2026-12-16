import { jsonResponse } from "@/server/response";
import { getRecentLogs } from "@/lib/usageDb";

export async function GET() {
  try {
    const logs = await getRecentLogs(200);
    return jsonResponse(logs);
  } catch (error) {
    console.error("Error fetching logs:", error);
    return jsonResponse({ error: "Failed to fetch logs" }, { status: 500 });
  }
}
