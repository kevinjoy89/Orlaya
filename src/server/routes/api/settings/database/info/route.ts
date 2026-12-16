import { jsonResponse } from "@/server/response";
import { DATA_FILE } from "@/lib/db/paths.js";

// 数据库文件位置。路径由网关回报而非界面硬编码：桌面版默认 ~/.orlaya，
// 但上游默认是 ~/.orlaya，DATA_DIR 还可覆盖。前缀 /api/settings/database 已在
// dashboardGuard 的 ALWAYS_PROTECTED 里，本路由自动要求有效会话。

export async function GET() {
  return jsonResponse(
    { path: DATA_FILE },
    { headers: { "Cache-Control": "no-store" } },
  );
}
