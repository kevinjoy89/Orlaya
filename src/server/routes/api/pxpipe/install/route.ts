import { jsonResponse } from "@/server/response";
import { installPxpipe } from "@/lib/pxpipe/install.js";
import { unloadPxpipe } from "@/lib/pxpipe/loader.js";
import { runHealthCheck } from "@/lib/pxpipe/service.js";


// Install (or repair — same operation, reinstalls @latest) then re-run the health check.
export async function POST() {
  try {
    const info = await installPxpipe();
    unloadPxpipe(); // drop any previously-loaded version so health loads the fresh one
    const health = await runHealthCheck();
    return jsonResponse({ ...info, health });
  } catch (error) {
    return jsonResponse({ error: error.message, code: error.code || null }, { status: 500 });
  }
}
