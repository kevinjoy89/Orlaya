import { jsonResponse } from "@/server/response";
import { stopHeadroomProxy } from "@/lib/headroom/process";


export async function POST() {
  try {
    const result = stopHeadroomProxy();
    const status = result.stopped ? 200 : 409;
    return jsonResponse({ ...result }, { status });
  } catch (error) {
    return jsonResponse({ error: error.message, code: error.code || null }, { status: 500 });
  }
}
