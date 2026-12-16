import { jsonResponse } from "@/server/response";
import { unloadPxpipe, loadPxpipe } from "@/lib/pxpipe/loader.js";
import { getPxpipeStatus } from "@/lib/pxpipe/service.js";


// Reload the in-process module (picks up an upgraded install without a server restart).
export async function POST() {
  try {
    unloadPxpipe();
    await loadPxpipe();
    return jsonResponse(getPxpipeStatus());
  } catch (error) {
    return jsonResponse({ error: error.message, code: error.code || null }, { status: 500 });
  }
}
