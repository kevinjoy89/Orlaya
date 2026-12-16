import { jsonResponse } from "@/server/response";
import {
  getDeletedModels,
  deleteBuiltInModels,
  restoreDeletedModels,
} from "@/lib/db/index.js";

// Upper bound for one request; the stored list is what the panel re-sends.
const MAX_DELETED_IDS = 500;

// GET /api/models/deleted?providerAlias=xxx
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const providerAlias = searchParams.get("providerAlias");
    const all = await getDeletedModels();
    if (providerAlias) return jsonResponse({ ids: all[providerAlias] || [] });
    return jsonResponse({ deleted: all });
  } catch (error) {
    console.log("Error fetching deleted models:", error);
    return jsonResponse({ error: "Failed to fetch deleted models" }, { status: 500 });
  }
}

// POST /api/models/deleted  body: { providerAlias, ids: [...] }
export async function POST(request: Request) {
  try {
    const { providerAlias, ids } = await request.json();
    if (!providerAlias || !Array.isArray(ids)) {
      return jsonResponse({ error: "providerAlias and ids[] required" }, { status: 400 });
    }
    // The list is stored verbatim, so non-string entries would end up in the
    // record, and an unbounded array grows it without limit.
    const cleanIds = ids.filter((id) => typeof id === "string" && id.trim().length > 0);
    if (cleanIds.length !== ids.length) {
      return jsonResponse({ error: "ids[] must contain model ids" }, { status: 400 });
    }
    if (cleanIds.length > MAX_DELETED_IDS) {
      return jsonResponse({ error: `at most ${MAX_DELETED_IDS} ids[] per request` }, { status: 400 });
    }
    await deleteBuiltInModels(providerAlias, cleanIds);
    return jsonResponse({ success: true });
  } catch (error) {
    console.log("Error deleting models:", error);
    return jsonResponse({ error: "Failed to delete models" }, { status: 500 });
  }
}

// DELETE /api/models/deleted?providerAlias=xxx[&id=yyy]
export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const providerAlias = searchParams.get("providerAlias");
    const id = searchParams.get("id");
    if (!providerAlias) {
      return jsonResponse({ error: "providerAlias required" }, { status: 400 });
    }
    await restoreDeletedModels(providerAlias, id ? [id] : []);
    return jsonResponse({ success: true });
  } catch (error) {
    console.log("Error restoring deleted models:", error);
    return jsonResponse({ error: "Failed to restore deleted models" }, { status: 500 });
  }
}
