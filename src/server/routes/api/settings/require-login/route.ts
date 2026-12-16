import { jsonResponse } from "@/server/response";
import { getSettings } from "@/lib/localDb";

export async function GET() {
  try {
    const settings = await getSettings();
    const requireLogin = settings.requireLogin !== false;
    return jsonResponse({ requireLogin });
  } catch (error) {
    return jsonResponse({ requireLogin: true }, { status: 200 });
  }
}
