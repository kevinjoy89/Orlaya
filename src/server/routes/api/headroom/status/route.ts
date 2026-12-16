import { jsonResponse } from "@/server/response";
import { getSettings } from "@/lib/localDb";
import { DEFAULT_HEADROOM_URL, getHeadroomStatus } from "@/lib/headroom/detect";
import { getManagedPid } from "@/lib/headroom/process";


export async function GET() {
  try {
    const settings = await getSettings();
    const url = settings.headroomUrl || DEFAULT_HEADROOM_URL;
    const status = await getHeadroomStatus(url);
    const managedPid = getManagedPid();
    return jsonResponse({ ...status, url, managedPid });
  } catch (error) {
    return jsonResponse({ error: error.message }, { status: 500 });
  }
}
