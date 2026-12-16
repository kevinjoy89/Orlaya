import { jsonResponse } from "@/server/response";
import { getPxpipeStats } from "@/lib/pxpipe/events.js";


export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const recentLimit = Math.min(Number(searchParams.get("limit")) || 100, 500);
    return jsonResponse(getPxpipeStats({ recentLimit }));
  } catch (error) {
    return jsonResponse({ error: error.message }, { status: 500 });
  }
}
