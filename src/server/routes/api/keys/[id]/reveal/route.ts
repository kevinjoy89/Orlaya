import { jsonResponse, NO_STORE_HEADERS } from "@/server/response";
import { getApiKeyById } from "@/lib/localDb";

/**
 * GET /api/keys/[id]/reveal - Hand out one key's secret on explicit request.
 *
 * The list endpoint only carries the masked form, so the secret reaches the
 * browser only when the user actually asks for it (the reveal toggle, or the
 * tool cards that write the key into an external CLI configuration).
 */
export async function GET(request, { params }: any) {
  try {
    const { id } = await params;
    const key = await getApiKeyById(id);
    if (!key) {
      return jsonResponse({ error: "Key not found" }, { status: 404 });
    }
    return jsonResponse({ key: key.key }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.log("Error revealing key:", error);
    return jsonResponse({ error: "Failed to reveal key" }, { status: 500 });
  }
}
