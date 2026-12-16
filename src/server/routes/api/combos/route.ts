import { jsonResponse } from "@/server/response";
import { getCombos, createCombo, getComboByName } from "@/lib/localDb";


// Validate combo name: only a-z, A-Z, 0-9, -, _
const VALID_NAME_REGEX = /^[a-zA-Z0-9_.\-]+$/;

// GET /api/combos - Get all combos
export async function GET() {
  try {
    const combos = await getCombos();
    return jsonResponse({ combos });
  } catch (error) {
    console.log("Error fetching combos:", error);
    return jsonResponse({ error: "Failed to fetch combos" }, { status: 500 });
  }
}

// POST /api/combos - Create new combo
export async function POST(request) {
  try {
    const body = await request.json();
    const { name, models, kind } = body;

    if (!name) {
      return jsonResponse({ error: "Name is required" }, { status: 400 });
    }

    // Validate name format
    if (!VALID_NAME_REGEX.test(name)) {
      return jsonResponse({ error: "Name can only contain letters, numbers, -, _ and ." }, { status: 400 });
    }

    // Check if name already exists
    const existing = await getComboByName(name);
    if (existing) {
      return jsonResponse({ error: "Combo name already exists" }, { status: 400 });
    }

    const combo = await createCombo({ name, models: models || [], kind: kind || null });

    return jsonResponse(combo, { status: 201 });
  } catch (error) {
    console.log("Error creating combo:", error);
    return jsonResponse({ error: "Failed to create combo" }, { status: 500 });
  }
}
