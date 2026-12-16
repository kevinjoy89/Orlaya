import { jsonResponse } from "@/server/response";
import { getModelAliases, setModelAlias, deleteModelAlias } from "@/models";


// GET /api/models/alias - Get all aliases
export async function GET() {
  try {
    const aliases = await getModelAliases();
    return jsonResponse({ aliases });
  } catch (error) {
    console.log("Error fetching aliases:", error);
    return jsonResponse({ error: "Failed to fetch aliases" }, { status: 500 });
  }
}

// PUT /api/models/alias - Set model alias
export async function PUT(request) {
  try {
    const body = await request.json();
    const { model, alias } = body;

    if (!model || !alias) {
      return jsonResponse({ error: "Model and alias required" }, { status: 400 });
    }

    await setModelAlias(alias, model);

    return jsonResponse({ success: true, model, alias });
  } catch (error) {
    console.log("Error updating alias:", error);
    return jsonResponse({ error: "Failed to update alias" }, { status: 500 });
  }
}

// DELETE /api/models/alias?alias=xxx - Delete alias
export async function DELETE(request) {
  try {
    const { searchParams } = new URL(request.url);
    const alias = searchParams.get("alias");

    if (!alias) {
      return jsonResponse({ error: "Alias required" }, { status: 400 });
    }

    await deleteModelAlias(alias);

    return jsonResponse({ success: true });
  } catch (error) {
    console.log("Error deleting alias:", error);
    return jsonResponse({ error: "Failed to delete alias" }, { status: 500 });
  }
}
