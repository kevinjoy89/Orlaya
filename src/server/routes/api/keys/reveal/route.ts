import { jsonResponse, NO_STORE_HEADERS } from "@/server/response";
import { getApiKeyById } from "@/lib/localDb";

const MAX_REVEAL_IDS = 50;

/**
 * POST /api/keys/reveal - Hand out several keys' secrets in one round trip.
 *
 * The tool cards that write a gateway key into an external CLI configuration
 * need the raw value, but only while the user has that card open — so the
 * panel reveals exactly the keys it is about to use instead of receiving every
 * key on every page load.
 */
export async function POST(request) {
  try {
    const body = await request.json().catch(() => ({}));
    const ids = Array.isArray(body?.ids) ? body.ids.filter((id) => typeof id === "string" && id.length > 0) : [];
    if (ids.length === 0) {
      return jsonResponse({ error: "ids[] required" }, { status: 400 });
    }
    if (ids.length > MAX_REVEAL_IDS) {
      return jsonResponse({ error: `at most ${MAX_REVEAL_IDS} ids[] per request` }, { status: 400 });
    }

    const keys = [];
    for (const id of ids) {
      const key = await getApiKeyById(id);
      if (key) keys.push({ id: key.id, key: key.key });
    }
    return jsonResponse({ keys }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.log("Error revealing keys:", error);
    return jsonResponse({ error: "Failed to reveal keys" }, { status: 500 });
  }
}
