import { getCopyableProviderKey } from "@/lib/providerConnectionResponse";
import { getProviderConnectionById } from "@/lib/db/index";
import { canReadDashboardSecret } from "@/server/guard";
import { jsonResponse, NO_STORE_HEADERS } from "@/server/response";

/**
 * Reveal only the selected credential after verifying dashboard access
 * @param request Dashboard request
 * @param context Matched connection identifier
 * @returns A non-cacheable secret or a generic error
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    if (!await canReadDashboardSecret(request)) {
      return jsonResponse({ error: "Unauthorized" }, { status: 401 });
    }
    const { id } = await params;
    const connection = await getProviderConnectionById(id);
    const apiKey = getCopyableProviderKey(connection);
    if (!apiKey) {
      return jsonResponse({ error: "Key unavailable" }, { status: 404 });
    }
    return jsonResponse({ apiKey }, { headers: NO_STORE_HEADERS });
  } catch {
    return jsonResponse({ error: "Failed to read provider key" }, { status: 500 });
  }
}
