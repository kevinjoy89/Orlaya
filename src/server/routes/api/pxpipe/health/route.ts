import { jsonResponse } from "@/server/response";
import { runHealthCheck } from "@/lib/pxpipe/service.js";


export async function POST() {
  try {
    const result = await runHealthCheck();
    return jsonResponse(result);
  } catch (error) {
    return jsonResponse({ healthy: false, checks: [], error: error.message }, { status: 500 });
  }
}

// GET mirrors POST so the card can probe on page load without a mutation call.
export const GET = POST;
