import { jsonResponse, NO_STORE_HEADERS } from "@/server/response";
import { getApiKeys, createApiKey } from "@/lib/localDb";
import { getConsistentMachineId } from "@/shared/utils/machineId";
import { toListedKey } from "@/lib/apiKeyListing";

// GET /api/keys - List API keys (masked; use the reveal endpoint for the raw value)
export async function GET() {
  try {
    const keys = await getApiKeys();
    return jsonResponse({ keys: keys.map(toListedKey) }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.log("Error fetching keys:", error);
    return jsonResponse({ error: "Failed to fetch keys" }, { status: 500 });
  }
}

// POST /api/keys - Create new API key
export async function POST(request) {
  try {
    const body = await request.json();
    const { name } = body;

    if (!name) {
      return jsonResponse({ error: "Name is required" }, { status: 400 });
    }

    // Always get machineId from server
    const machineId = await getConsistentMachineId();
    const apiKey = await createApiKey(name, machineId);

    // The creator is the one user who must see the secret: it is shown once,
    // right here, and never travels to the browser again.
    return jsonResponse({
      key: apiKey.key,
      name: apiKey.name,
      id: apiKey.id,
      machineId: apiKey.machineId,
    }, { status: 201, headers: NO_STORE_HEADERS });
  } catch (error) {
    console.log("Error creating key:", error);
    return jsonResponse({ error: "Failed to create key" }, { status: 500 });
  }
}
