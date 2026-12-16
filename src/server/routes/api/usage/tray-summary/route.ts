import { jsonResponse } from "@/server/response";
import { getTraySummary } from "@/lib/usageDb";


// 桌面壳托盘专用轻量端点：一次返回日/周/月/年/全部五组 token 聚合
// 鉴权沿用 /api/* 的 deny-by-default（CLI token 或已登录会话）
export async function GET(): Promise<Response> {
  try {
    const summary = await getTraySummary();
    return jsonResponse(summary);
  } catch (error) {
    console.error("[API] Failed to get tray usage summary:", error);
    return jsonResponse({ error: "Failed to fetch tray usage summary" }, { status: 500 });
  }
}
