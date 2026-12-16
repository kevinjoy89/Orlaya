import { jsonResponse } from "@/server/response";
import { countAgentUsageEvents, getAgentUsageEvents } from "@/lib/usageDb";
import { resolveWindowFromParams } from "@/lib/usagePeriod";
import { getUsageCostDetails } from "@/lib/db/repos/usageCostsRepo.js";


// 本机 Agent 用量明细端点：分页返回逐条事件（时间/工具/模型/token 拆分/
// 成本/经 Orlaya 标注）。不含会话正文与 prompt 文本（spec 明细红线）。
// 时间窗可用 period（周期名，按当前周期口径换算）或 startDate/endDate 显式指定。
export async function GET(request: Request): Promise<Response> {
  try {
    const { searchParams } = new URL(request.url);
    const limit = Number(searchParams.get("limit")) || 100;
    const offset = Number(searchParams.get("offset")) || 0;
    const window = await resolveWindowFromParams(searchParams);
    // 事件列表与总数为两次查询，二者使用同一时间窗保证分页语义一致
    const [events, total] = await Promise.all([
      getAgentUsageEvents({ limit, offset, startDate: window.startDate, endDate: window.endDate }),
      countAgentUsageEvents({ startDate: window.startDate, endDate: window.endDate }),
    ]);
    if (searchParams.get("withCosts") !== "1") return jsonResponse({ events, total });
    const costs = await getUsageCostDetails("local", events.map((event) => event.id));
    return jsonResponse({ events: events.map((event) => ({ ...event, pricing: costs.get(event.id) ?? null })), total });
  } catch (error) {
    console.error("[API] Failed to load agent usage events:", error);
    return jsonResponse(
      { error: "Failed to load agent usage events" },
      { status: 500 },
    );
  }
}
