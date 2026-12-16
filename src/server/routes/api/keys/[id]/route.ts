import { jsonResponse, NO_STORE_HEADERS } from "@/server/response";
import { deleteApiKey, getApiKeyById, updateApiKey } from "@/lib/localDb";
import { validateKeyAccessInput } from "@/shared/utils/keyAccess.js";
import { toListedKey } from "@/lib/apiKeyListing";

// GET /api/keys/[id] - Get single key (masked; the reveal endpoint returns the secret)
export async function GET(request, { params }: any) {
  try {
    const { id } = await params;
    const key = await getApiKeyById(id);
    if (!key) {
      return jsonResponse({ error: "Key not found" }, { status: 404 });
    }
    return jsonResponse({ key: toListedKey(key) }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.log("Error fetching key:", error);
    return jsonResponse({ error: "Failed to fetch key" }, { status: 500 });
  }
}

// PUT /api/keys/[id] - Update key
export async function PUT(request, { params }: any) {
  try {
    const { id } = await params;
    const body = await request.json();
    const { isActive, access } = body;

    const existing = await getApiKeyById(id);
    if (!existing) {
      return jsonResponse({ error: "Key not found" }, { status: 404 });
    }

    const updateData = {};
    if (isActive !== undefined) (updateData as any).isActive = isActive;
    if (access !== undefined) {
      const checked = validateKeyAccessInput(access);
      if (!checked.ok) return jsonResponse({ error: checked.error }, { status: 400 });
      (updateData as any).access = checked.value;
    }

    const updated = await updateApiKey(id, updateData);

    return jsonResponse({ key: toListedKey(updated) });
  } catch (error) {
    console.log("Error updating key:", error);
    return jsonResponse({ error: "Failed to update key" }, { status: 500 });
  }
}

// DELETE /api/keys/[id] - Delete API key
export async function DELETE(request, { params }: any) {
  try {
    const { id } = await params;

    const deleted = await deleteApiKey(id);
    if (!deleted) {
      return jsonResponse({ error: "Key not found" }, { status: 404 });
    }

    return jsonResponse({ message: "Key deleted successfully" });
  } catch (error) {
    console.log("Error deleting key:", error);
    return jsonResponse({ error: "Failed to delete key" }, { status: 500 });
  }
}
