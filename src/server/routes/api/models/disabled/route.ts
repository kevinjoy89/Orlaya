import { jsonResponse } from "@/server/response";
import { getDisabledModels, disableModels, enableModels } from "@/lib/db/index.js";


// GET /api/models/disabled?providerAlias=xxx
export async function GET(request) {
  try {
    const { searchParams } = new URL(request.url);
    const providerAlias = searchParams.get("providerAlias");
    const all = await getDisabledModels();
    if (providerAlias) return jsonResponse({ ids: all[providerAlias] || [] });
    return jsonResponse({ disabled: all });
  } catch (error) {
    console.log("Error fetching disabled models:", error);
    return jsonResponse({ error: "Failed to fetch disabled models" }, { status: 500 });
  }
}

// POST /api/models/disabled  body: { providerAlias, ids: [...] }
export async function POST(request) {
  try {
    const { providerAlias, ids } = await request.json();
    if (!providerAlias || !Array.isArray(ids)) {
      return jsonResponse({ error: "providerAlias and ids[] required" }, { status: 400 });
    }
    await disableModels(providerAlias, ids);
    return jsonResponse({ success: true });
  } catch (error) {
    console.log("Error disabling models:", error);
    return jsonResponse({ error: "Failed to disable models" }, { status: 500 });
  }
}

// DELETE /api/models/disabled?providerAlias=xxx[&id=yyy]
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const providerAlias = searchParams.get("providerAlias");
    const id = searchParams.get("id");
    if (!providerAlias) {
      return jsonResponse({ error: "providerAlias required" }, { status: 400 });
    }
    await enableModels(providerAlias, id ? [id] : []);
    return jsonResponse({ success: true });
  } catch (error) {
    console.log("Error enabling models:", error);
    return jsonResponse({ error: "Failed to enable models" }, { status: 500 });
  }
}
