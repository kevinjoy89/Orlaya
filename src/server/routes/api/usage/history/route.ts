import { jsonResponse } from "@/server/response";
import { getUsageStats } from "@/lib/usageDb";

export async function GET() {
  try {
    const stats = await getUsageStats();
    return jsonResponse(stats);
  } catch (error) {
    console.error("Error fetching usage stats:", error);
    return jsonResponse({ error: "Failed to fetch usage stats" }, { status: 500 });
  }
}
