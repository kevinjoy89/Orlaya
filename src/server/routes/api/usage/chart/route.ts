import { jsonResponse } from "@/server/response";
import { getChartData } from "@/lib/usageDb";

// 周期名与 /usagePeriod 的换算保持一致；旧周期值（today/24h/7d/30d/60d）已下线
const VALID_PERIODS = new Set(["day", "week", "month", "year", "all"]);

export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const period = searchParams.get("period") || "day";

    if (!VALID_PERIODS.has(period)) {
      return jsonResponse({ error: "Invalid period" }, { status: 400 });
    }

    const data = await getChartData(period);
    return jsonResponse(data);
  } catch (error) {
    console.error("[API] Failed to get chart data:", error);
    return jsonResponse({ error: "Failed to fetch chart data" }, { status: 500 });
  }
}
