import { jsonResponse } from "@/server/response";
import { getAgentTraySummary } from "@/lib/usageDb";


// 桌面壳托盘专用轻量端点：返回日/周/月/年/全部五组本地会话聚合
// 形状与 /api/usage/tray-summary 完全同构，壳侧按托盘数据源选择其一
// 鉴权沿用 /api/* 的 deny-by-default（CLI token 或已登录会话）
export async function GET(): Promise<Response> {
  try {
    const summary = await getAgentTraySummary();
    return jsonResponse(summary);
  } catch (error) {
    console.error("[API] Failed to get agent tray usage summary:", error);
    return jsonResponse({ error: "Failed to fetch agent tray usage summary" }, { status: 500 });
  }
}
