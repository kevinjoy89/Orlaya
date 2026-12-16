import { jsonResponse } from "@/server/response";
import { getModelAliases, setModelAlias, getCustomModels, getModelCapsOverrides } from "@/models";
import { getDisabledModels, getDeletedModels } from "@/lib/db/index.js";
import { AI_MODELS } from "@/shared/constants/config";
import { getProviderAlias, ALIAS_TO_ID } from "@/shared/constants/providers";
import { getCapabilitiesForModel } from "engine/providers/capabilities.js";

// GET /api/models - Get models with aliases
export async function GET() {
  try {
    const modelAliases = await getModelAliases();
    const disabled = await getDisabledModels();
    const deleted = typeof getDeletedModels === "function" ? await getDeletedModels() : {};
    const capsOverrides = typeof getModelCapsOverrides === "function" ? await getModelCapsOverrides() : {};

    const models = AI_MODELS
      .filter((m) => {
        const alias = getProviderAlias(m.provider) || m.provider;
        const disabledList = disabled[alias] || disabled[m.provider] || [];
        const deletedList = deleted[alias] || deleted[m.provider] || [];
        return !disabledList.includes(m.model) && !deletedList.includes(m.model);
      })
      .map((m) => {
        const fullModel = `${m.provider}/${m.model}`;
        const providerAlias = getProviderAlias(m.provider) || m.provider;
        const routedModel = `${providerAlias}/${m.model}`;
        const c = getCapabilitiesForModel(m.provider, m.model);
        const overrideCaps =
          capsOverrides[`${providerAlias}|${m.model}`]
          || capsOverrides[`${m.provider}|${m.model}`]
          || {};
        return {
          ...m,
          fullModel,
          routedModel,
          alias: modelAliases[fullModel] || m.model,
          caps: {
            vision: c.vision,
            search: c.search,
            reasoning: c.reasoning,
            contextWindow: c.contextWindow,
            maxOutput: c.maxOutput,
            ...overrideCaps,
          },
        };
      });

    // Custom models ride along; their stored caps override the name heuristic.
    // A custom row whose provider alias routes to an already-listed model is a
    // pure shadow: the real entry wins (and is listed first), but this row would
    // land later with the same routedModel key and the client's last-write-wins
    // map then serves its thinner caps (a pre-registry "add custom model" row
    // stores {vision, reasoning} only — no contextWindow). Drop the shadow and
    // resolve the survivors' provider id, not the UI alias: the capability
    // tables are keyed by provider id, and an alias like `ocg` misses the
    // provider-scoped entries and falls back to the generic patterns.
    const seenFull = new Set(models.map((m) => m.fullModel));
    const seenRouted = new Set(models.map((m) => m.routedModel));
    const customModels = (await getCustomModels()).filter((m) => {
      if (!(m as any)?.id || ((m as any).kind || (m as any).type || "llm") !== "llm") return false;
      if (seenRouted.has(`${(m as any).providerAlias}/${(m as any).id}`)) return false;
      return !seenFull.has(`${(m as any).providerAlias}/${(m as any).id}`);
    });
    for (const m of customModels) {
      const fullModel = `${(m as any).providerAlias}/${(m as any).id}`;
      const providerId = ALIAS_TO_ID[(m as any).providerAlias] || (m as any).providerAlias;
      const c = getCapabilitiesForModel(providerId, (m as any).id);
      models.push({
        provider: (m as any).providerAlias,
        model: (m as any).id,
        name: (m as any).name || (m as any).id,
        fullModel,
        routedModel: fullModel,
        alias: modelAliases[fullModel] || (m as any).id,
        caps: {
          vision: c.vision,
          search: c.search,
          reasoning: c.reasoning,
          contextWindow: c.contextWindow,
          maxOutput: c.maxOutput,
          ...((m as any).caps || {}),
        },
      });
    }

    return jsonResponse({ models });
  } catch (error) {
    console.log("Error fetching models:", error);
    return jsonResponse({ error: "Failed to fetch models" }, { status: 500 });
  }
}

// PUT /api/models - Update model alias
export async function PUT(request) {
  try {
    const body = await request.json();
    const { model, alias } = body;

    if (!model || !alias) {
      return jsonResponse({ error: "Model and alias required" }, { status: 400 });
    }

    const modelAliases = await getModelAliases();

    // Check if alias already exists for different model
    const existingModel = Object.entries(modelAliases).find(
      ([key, val]) => val === alias && key !== model
    );

    if (existingModel) {
      return jsonResponse({ error: "Alias already in use" }, { status: 400 });
    }

    // Update alias
    await setModelAlias(model, alias);

    return jsonResponse({ success: true, model, alias });
  } catch (error) {
    console.log("Error updating alias:", error);
    return jsonResponse({ error: "Failed to update alias" }, { status: 500 });
  }
}
