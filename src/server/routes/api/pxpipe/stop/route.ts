import { jsonResponse } from "@/server/response";
import { unloadPxpipe } from "@/lib/pxpipe/loader.js";
import { getPxpipeStatus } from "@/lib/pxpipe/service.js";


// "Stop" in library mode = drop the in-process module; requests fail open to
// uncompressed passthrough until it is started again.
export async function POST() {
  try {
    const wasLoaded = unloadPxpipe();
    return jsonResponse({ stopped: wasLoaded, ...getPxpipeStatus() });
  } catch (error) {
    return jsonResponse({ error: error.message }, { status: 500 });
  }
}
