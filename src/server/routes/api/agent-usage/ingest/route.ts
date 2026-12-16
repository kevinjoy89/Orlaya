import { jsonResponse } from "@/server/response";
import { ingestAgentUsageEvents, pruneAgentUsageEvents } from "@/lib/usageDb";
import { hasValidCliToken } from "@/dashboardGuard";


// 懒清理节流：750 天保留期（ADR-0012）由上报流量顺带兑现，避免常驻定时器。
// 进程级变量即可——清理是幂等的 DELETE，多实例重复执行无害。
let lastPruneAt = 0;
const PRUNE_INTERVAL_MS = 24 * 60 * 60 * 1000;
// 单批事件上限：壳侧本来就按 5000/批上报，超出部分截断而不是整批拒绝，
// 避免异常或恶意调用把单事务的内存与写锁拖成不可控
const MAX_EVENTS_PER_BATCH = 5000;

// 桌面壳采集器专用上报端点：本机 Agent 用量事件的批量入库（幂等）。
// 仅壳可调用：route 内强制校验 CLI token——面板请求没有该请求头，浏览器形态
// 被天然拒绝（/api/* 的 deny-by-default 之外再收紧一层，见 agent-usage-ingest spec）。
export async function POST(request: Request): Promise<Response> {
  if (!(await hasValidCliToken(request))) {
    return jsonResponse({ error: "unauthorized" }, { status: 401 });
  }
  try {
    const body = await request.json();
    const events = Array.isArray(body?.events) ? body.events.slice(0, MAX_EVENTS_PER_BATCH) : [];
    if (!events.length) {
      return jsonResponse({ error: "events required" }, { status: 400 });
    }
    if (Date.now() - lastPruneAt > PRUNE_INTERVAL_MS) {
      lastPruneAt = Date.now();
      // fire-and-forget：清理失败不影响本次上报，下个周期重试
      pruneAgentUsageEvents().catch(() => {});
    }
    // 返回入库/去重条数：两者合计恒等于批次大小，壳据此推进游标
    const result = await ingestAgentUsageEvents(events);
    return jsonResponse(result);
  } catch (error) {
    console.error("[API] Failed to ingest agent usage events:", error);
    return jsonResponse(
      { error: "Failed to ingest agent usage events" },
      { status: 500 },
    );
  }
}
