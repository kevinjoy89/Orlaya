import { jsonResponse } from "@/server/response";
import { clearLiveLogs, getLiveLogs, initLiveLogCapture } from "@/lib/liveLogBuffer";

initLiveLogCapture();

export async function GET() {
  try {
    const logs = getLiveLogs();
    return jsonResponse({ success: true, logs });
  } catch (error) {
    console.error("Error getting live logs:", error);
    return jsonResponse({ success: false, error: error.message }, { status: 500 });
  }
}

export async function DELETE() {
  try {
    clearLiveLogs();
    return jsonResponse({ success: true });
  } catch (error) {
    console.error("Error clearing live logs:", error);
    return jsonResponse({ success: false, error: error.message }, { status: 500 });
  }
}
