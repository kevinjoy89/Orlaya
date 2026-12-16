import { jsonResponse } from "@/server/response";
import { pingModelByKind } from "./ping";

// POST /api/models/test - Ping a single model via internal completions or embeddings
export async function POST(request) {
  try {
    const { model, kind } = await request.json();
    if (!model) return jsonResponse({ error: "Model required" }, { status: 400 });
    const result = await pingModelByKind(model, kind || "llm");
    return jsonResponse(result);
  } catch (err) {
    return jsonResponse({ ok: false, error: err.message }, { status: 500 });
  }
}
