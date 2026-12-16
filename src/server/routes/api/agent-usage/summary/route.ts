import { jsonResponse } from "@/server/response";
import { getAgentUsageSummary } from "@/lib/usageDb";
import { resolveWindowFromParams } from "@/lib/usagePeriod";


// 本机 Agent 用量聚合端点：三口径（直连/经 Orlaya/合计）+ 各维度分组。
// 供面板 Overview 区块消费；与 /api/usage/stats 同一鉴权面（面板登录态）。
// 时间窗可用 period（周期名，按当前周期口径换算）或 startDate/endDate 显式指定。
export async function GET(request: Request): Promise<Response> {
  try {
    const { searchParams } = new URL(request.url);
    const filter = await resolveWindowFromParams(searchParams);
    return jsonResponse(await getAgentUsageSummary(filter));
  } catch (error) {
    console.error("[API] Failed to load agent usage summary:", error);
    return jsonResponse(
      { error: "Failed to load agent usage summary" },
      { status: 500 },
    );
  }
}
