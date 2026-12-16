import { jsonResponse } from "@/server/response";
import {
  getCustomModels,
  addCustomModel,
  addCustomModelsBatch,
  replaceCustomModel,
  deleteCustomModel,
  getModelCapsOverrides,
  setModelCapsOverride,
  deleteModelCapsOverride,
} from "@/models";
import { restoreDeletedModels } from "@/lib/db/index.js";
import { CAPACITY_META, isSttTransport } from "@/shared/constants/models";

// Custom model rows are keyed by type, and the type decides how the row is
// routed (service kind) and whether a transport applies (stt only). An unknown
// type creates a row nothing can see or delete, so it is rejected up front.
// The set mirrors the per-model type mapping of /v1/models.
const CUSTOM_MODEL_TYPES = ["llm", "stt", "embedding", "image", "imageToText", "tts", "video"];

// Whitelist boolean capability keys and positive integer token limit overrides
function sanitizeCaps(caps: any) {
  if (!caps || typeof caps !== "object") return null;
  const clean: Record<string, boolean | number> = {};
  for (const key of Object.keys(CAPACITY_META)) {
    if (typeof caps[key] === "boolean") clean[key] = caps[key];
  }
  for (const limitKey of ["contextWindow", "maxOutput"]) {
    const raw = caps[limitKey];
    if (raw === undefined || raw === null || raw === "") continue;
    const num = Number(raw);
    if (Number.isFinite(num) && num > 0) {
      clean[limitKey] = Math.floor(num);
    }
  }
  return Object.keys(clean).length ? clean : null;
}

// Accepted STT transport markers live in the shared whitelist
// (src/shared/constants/models STT_TRANSPORT_META)
function sanitizeTransport(transport: any, type: string) {
  if (type !== "stt" || !isSttTransport(transport)) return null;
  return transport.trim();
}

function normalizeCustomModelInput(item: any) {
  const providerAlias = typeof item?.providerAlias === "string" ? item.providerAlias.trim() : "";
  const id = typeof item?.id === "string" ? item.id.trim() : "";
  if (!providerAlias || !id) return null;
  const rawType = typeof item?.type === "string" && item.type.trim() ? item.type.trim() : "llm";
  if (!CUSTOM_MODEL_TYPES.includes(rawType)) return null;
  const type = rawType;
  const name = typeof item?.name === "string" && item.name.trim() ? item.name.trim() : undefined;
  const cleanCaps = sanitizeCaps(item?.caps);
  const cleanTransport = sanitizeTransport(item?.transport, type);
  return {
    providerAlias,
    id,
    type,
    ...(name ? { name } : {}),
    ...(cleanCaps ? { caps: cleanCaps } : {}),
    ...(cleanTransport ? { transport: cleanTransport } : {}),
  };
}

async function restoreReaddedDeletedModels(items: Array<{ providerAlias: string; id: string }>) {
  if (typeof restoreDeletedModels !== "function") return;
  const grouped = new Map<string, string[]>();
  for (const item of items) {
    if (!item?.providerAlias || !item?.id) continue;
    const list = grouped.get(item.providerAlias) || [];
    list.push(item.id);
    grouped.set(item.providerAlias, list);
  }
  for (const [providerAlias, ids] of grouped.entries()) {
    await restoreDeletedModels(providerAlias, ids);
  }
}

// GET /api/models/custom - List all custom models and built-in capability overrides
export async function GET() {
  try {
    const models = await getCustomModels();
    const capsOverrides = typeof getModelCapsOverrides === "function"
      ? await getModelCapsOverrides()
      : {};
    return jsonResponse({ models, capsOverrides });
  } catch (error) {
    console.log("Error fetching custom models:", error);
    return jsonResponse({ error: "Failed to fetch custom models" }, { status: 500 });
  }
}

// POST /api/models/custom - Add one or a batch of custom models
export async function POST(request: Request) {
  try {
    const body = await request.json();

    if (Array.isArray(body?.models)) {
      const normalized = body.models
        .map(normalizeCustomModelInput)
        .filter(Boolean) as any[];
      if (normalized.length === 0) {
        return jsonResponse({ error: "At least one valid model with providerAlias and id is required" }, { status: 400 });
      }
      const { addedCount, updatedCount } = await addCustomModelsBatch(normalized);
      await restoreReaddedDeletedModels(normalized);
      return jsonResponse({ success: true, addedCount, updatedCount });
    }

    const single = normalizeCustomModelInput(body);
    if (!single) {
      return jsonResponse({ error: "providerAlias and id required" }, { status: 400 });
    }
    const added = await addCustomModel(single);
    await restoreReaddedDeletedModels([single]);
    return jsonResponse({ success: true, added });
  } catch (error) {
    console.log("Error adding custom model:", error);
    return jsonResponse({ error: "Failed to add custom model" }, { status: 500 });
  }
}

// PUT /api/models/custom - Update capabilities/type for a custom or built-in model
export async function PUT(request: Request) {
  try {
    const body = await request.json();
    const providerAlias = typeof body?.providerAlias === "string" ? body.providerAlias.trim() : "";
    const id = typeof body?.id === "string" ? body.id.trim() : "";
    if (!providerAlias || !id) {
      return jsonResponse({ error: "providerAlias and id required" }, { status: 400 });
    }

    const type = typeof body?.type === "string" && body.type.trim() ? body.type.trim() : "llm";
    if (!CUSTOM_MODEL_TYPES.includes(type)) {
      return jsonResponse({ error: `type must be one of: ${CUSTOM_MODEL_TYPES.join(", ")}` }, { status: 400 });
    }
    const previousType = typeof body?.previousType === "string" && body.previousType.trim()
      ? body.previousType.trim()
      : undefined;
    if (previousType && !CUSTOM_MODEL_TYPES.includes(previousType)) {
      return jsonResponse({ error: `previousType must be one of: ${CUSTOM_MODEL_TYPES.join(", ")}` }, { status: 400 });
    }
    const cleanCaps = sanitizeCaps(body?.caps);
    const cleanTransport = sanitizeTransport(body?.transport, type);
    const isBuiltIn = body?.isBuiltIn === true;

    if (isBuiltIn) {
      if (cleanCaps && typeof setModelCapsOverride === "function") {
        await setModelCapsOverride({ providerAlias, id, caps: cleanCaps });
      } else if (typeof deleteModelCapsOverride === "function") {
        await deleteModelCapsOverride({ providerAlias, id });
      }

      if (type === "stt") {
        await addCustomModel({
          providerAlias,
          id,
          type: "stt",
          name: typeof body?.name === "string" && body.name.trim() ? body.name.trim() : id,
          ...(cleanCaps ? { caps: cleanCaps } : {}),
          ...(cleanTransport ? { transport: cleanTransport } : {}),
        });
      } else if (previousType === "stt") {
        await deleteCustomModel({ providerAlias, id, type: "stt" });
      }

      return jsonResponse({ success: true });
    }

    await replaceCustomModel({
      providerAlias,
      id,
      previousType,
      type,
      name: typeof body?.name === "string" && body.name.trim() ? body.name.trim() : undefined,
      caps: cleanCaps,
      transport: cleanTransport,
    });
    return jsonResponse({ success: true });
  } catch (error) {
    console.log("Error updating model capabilities:", error);
    return jsonResponse({ error: "Failed to update model capabilities" }, { status: 500 });
  }
}

// DELETE /api/models/custom?providerAlias=xxx&id=yyy&type=zzz
export async function DELETE(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const providerAlias = searchParams.get("providerAlias");
    const id = searchParams.get("id");
    const type = searchParams.get("type") || "llm";
    if (!providerAlias || !id) {
      return jsonResponse({ error: "providerAlias and id required" }, { status: 400 });
    }
    await deleteCustomModel({ providerAlias, id, type });
    return jsonResponse({ success: true });
  } catch (error) {
    console.log("Error deleting custom model:", error);
    return jsonResponse({ error: "Failed to delete custom model" }, { status: 500 });
  }
}
