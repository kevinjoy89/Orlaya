import { jsonResponse } from "@/server/response";
import { getSettings } from "@/lib/localDb";
import { getPxpipeStatus } from "@/lib/pxpipe/service.js";


export async function GET() {
  try {
    const settings = await getSettings();
    const status = getPxpipeStatus();
    return jsonResponse({
      ...status,
      enabled: !!settings.pxpipeEnabled,
      autoInstall: !!settings.pxpipeAutoInstall,
      minChars: settings.pxpipeMinChars,
      timeoutMs: settings.pxpipeTimeoutMs,
    });
  } catch (error) {
    return jsonResponse({ error: error.message }, { status: 500 });
  }
}
