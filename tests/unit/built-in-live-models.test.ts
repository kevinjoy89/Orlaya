// Unit tests for built-in provider live model fetching, capability inference/editing, and built-in model deletion.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deriveModelsEndpointFromTransport,
  getBuiltInModelsFetchCapability,
} from "@/shared/utils/providerModelsSupport.js";
import { FILTERS } from "@/server/routes/api/providers/suggested-models/filters.js";

const originalFetch = global.fetch;
const originalDataDir = process.env.DATA_DIR;

let liveModelsRoute: any;
let customModelsRoute: any;
let deletedModelsRoute: any;
let disabledModelsRoute: any;
let modelsRoute: any;
let v1ModelsRoute: any;
let createProviderConnection: any;
let getCustomModels: any;
let normalizeLiveCatalogModels: any;

beforeAll(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "Orlaya-live-models-test-"));
  vi.resetModules();
  liveModelsRoute = await import("@/server/routes/api/providers/live-models/route.js");
  customModelsRoute = await import("@/server/routes/api/models/custom/route.js");
  deletedModelsRoute = await import("@/server/routes/api/models/deleted/route.js");
  disabledModelsRoute = await import("@/server/routes/api/models/disabled/route.js");
  modelsRoute = await import("@/server/routes/api/models/route.js");
  v1ModelsRoute = await import("@/server/routes/api/v1/models/route.js");
  ({ createProviderConnection, getCustomModels } = await import("@/models/index.js"));
  ({ normalizeLiveCatalogModels } = await import("@/server/providers/liveModels.js"));
});

afterAll(() => {
  global.fetch = originalFetch;
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

beforeEach(() => {
  global.fetch = vi.fn();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("providerModelsSupport", () => {
  it("detects supported built-in providers and public catalog fallbacks", () => {
    expect(getBuiltInModelsFetchCapability("openai")).toMatchObject({
      supported: true,
      supportsConnection: true,
      supportsPublic: false,
      requiresConnection: true,
    });
    expect(getBuiltInModelsFetchCapability("openrouter")).toMatchObject({
      supported: true,
      supportsConnection: true,
      supportsPublic: true,
      requiresConnection: false,
    });
    expect(getBuiltInModelsFetchCapability("opencode")).toMatchObject({
      supported: true,
      supportsConnection: false,
      supportsPublic: true,
      requiresConnection: false,
    });
    expect(getBuiltInModelsFetchCapability("sambanova")).toMatchObject({
      supported: true,
      supportsConnection: true,
    });
    expect(getBuiltInModelsFetchCapability("xiaomi-tokenplan")).toMatchObject({
      supported: true,
      supportsConnection: true,
    });
  });

  it("excludes providers without standard /models endpoints and skips templated URLs", () => {
    for (const id of ["azure", "bedrock", "bedrock-xai", "vertex", "cloudflare-ai", "grok-web", "perplexity-web", "commandcode"]) {
      expect(getBuiltInModelsFetchCapability(id).supported).toBe(false);
    }
    expect(deriveModelsEndpointFromTransport({
      baseUrl: "https://api.cloudflare.com/client/v4/accounts/{accountId}/ai/v1/chat/completions",
      format: "openai",
    })).toBeNull();
  });

  it("derives /models endpoint for claude and openai transports", () => {
    expect(deriveModelsEndpointFromTransport({
      baseUrl: "https://api.example.com/v1/chat/completions",
      format: "openai",
    })).toMatchObject({
      url: "https://api.example.com/v1/models",
      authHeader: "Authorization",
      authPrefix: "Bearer ",
    });
    expect(deriveModelsEndpointFromTransport({
      baseUrl: "https://api.example.com/v1/messages",
      format: "claude",
    })).toMatchObject({
      url: "https://api.example.com/v1/models",
      authHeader: "x-api-key",
      authPrefix: "",
    });
  });
});

describe("normalizeLiveCatalogModels", () => {
  it("strips provider-owned prefixes and infers capabilities when upstream omits metadata", () => {
    const geminiModels = normalizeLiveCatalogModels("gemini", [
      { name: "models/gemini-2.5-pro", displayName: "Gemini 2.5 Pro", inputTokenLimit: 1048576, outputTokenLimit: 65536 },
      { name: "models/text-embedding-004", displayName: "Text Embedding 004" },
    ]);
    expect(geminiModels).toEqual([
      {
        id: "gemini-2.5-pro",
        name: "Gemini 2.5 Pro",
        type: "llm",
        contextLength: 1048576,
        maxOutputTokens: 65536,
        caps: { vision: true, reasoning: true },
      },
      { id: "text-embedding-004", name: "Text Embedding 004", type: "embedding" },
    ]);

    const glmModels = normalizeLiveCatalogModels("glm-cn", [
      { id: "GLM-4.5" },
      { id: "GLM-4.6V" },
    ]);
    expect(glmModels[0]).toMatchObject({
      id: "GLM-4.5",
      type: "llm",
      contextLength: 200000,
      maxOutputTokens: 64000,
      caps: { reasoning: true },
    });
    expect(glmModels[1]).toMatchObject({
      id: "GLM-4.6V",
      type: "llm",
      caps: { vision: true, reasoning: true },
    });

    const nousModels = normalizeLiveCatalogModels("nous", [
      {
        id: "nous/stepfun/step-5:free",
        upstreamModelId: "stepfun/step-5:free",
        name: "Step 5",
        contextLength: 131072,
      },
    ]);
    expect(nousModels[0]).toMatchObject({
      id: "stepfun/step-5:free",
      name: "Step 5",
      type: "llm",
      contextLength: 131072,
    });

    const openrouterModels = normalizeLiveCatalogModels("openrouter", [
      {
        id: "anthropic/claude-sonnet-4.5",
        name: "Claude Sonnet 4.5",
        context_length: 200000,
        top_provider: { max_completion_tokens: 64000 },
        architecture: { input_modalities: ["text", "image"], output_modalities: ["text"] },
        supported_parameters: ["reasoning"],
      },
    ]);
    expect(openrouterModels).toEqual([
      {
        id: "anthropic/claude-sonnet-4.5",
        name: "Claude Sonnet 4.5",
        type: "llm",
        contextLength: 200000,
        maxOutputTokens: 64000,
        caps: { vision: true, reasoning: true },
      },
    ]);
  });
});

describe("GET /api/providers/live-models", () => {
  it("fetches public catalog when provider has no active connection", async () => {
    (global.fetch as any).mockResolvedValueOnce(Response.json({
      data: [
        { id: "anthropic/claude-opus-4", name: "Claude Opus 4", context_length: 200000, pricing: { prompt: "0.01", completion: "0.03" } },
        { id: "qwen/qwen3-coder:free", name: "Qwen3 Coder Free", context_length: 256000, pricing: { prompt: "0", completion: "0" } },
      ],
    }));

    const res = await liveModelsRoute.GET(new Request("http://localhost/api/providers/live-models?providerId=openrouter"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.source).toBe("public");
    // Unlike suggested-models free filter, live-models exposes full catalog entries
    expect(body.models.map((m: any) => m.id)).toEqual(["anthropic/claude-opus-4", "qwen/qwen3-coder:free"]);
  });

  it("returns 400 when provider requires a connection and none exists", async () => {
    const res = await liveModelsRoute.GET(new Request("http://localhost/api/providers/live-models?providerId=deepseek"));
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("active connection");
  });

  it("uses active connection credentials and propagates auth errors instead of falling back", async () => {
    const conn = await createProviderConnection({
      provider: "openai",
      authType: "apikey",
      apiKey: "sk-test-invalid",
      name: "My OpenAI",
      testStatus: "active",
    });

    (global.fetch as any).mockResolvedValueOnce(Response.json({
      data: [
        { id: "gpt-5.4", object: "model" },
        { id: "text-embedding-3-large", object: "model" },
      ],
    }));

    const okRes = await liveModelsRoute.GET(
      new Request(`http://localhost/api/providers/live-models?providerId=openai&connectionId=${conn.id}`),
    );
    expect(okRes.status).toBe(200);
    const okBody = await okRes.json();
    expect(okBody.source).toBe("connection");
    expect(okBody.connectionId).toBe(conn.id);
    expect(okBody.models[0]).toMatchObject({ id: "gpt-5.4", name: "gpt-5.4", type: "llm" });
    expect(okBody.models[1]).toEqual({ id: "text-embedding-3-large", name: "text-embedding-3-large", type: "embedding" });

    // Mismatched providerId/connectionId must be rejected
    const mismatchRes = await liveModelsRoute.GET(
      new Request(`http://localhost/api/providers/live-models?providerId=claude&connectionId=${conn.id}`),
    );
    expect(mismatchRes.status).toBe(400);

    // Upstream 401 should surface directly
    (global.fetch as any).mockResolvedValueOnce(new Response("Unauthorized", { status: 401 }));
    const errRes = await liveModelsRoute.GET(
      new Request(`http://localhost/api/providers/live-models?providerId=openai&connectionId=${conn.id}`),
    );
    expect(errRes.status).toBe(401);
  });
});

describe("POST & PUT /api/models/custom capabilities editing", () => {
  it("inserts, updates capabilities, switches llm<->stt, and applies built-in overrides", async () => {
    const firstRes = await customModelsRoute.POST(new Request("http://localhost/api/models/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        models: [
          {
            providerAlias: "openai",
            id: "gpt-5.4-live",
            name: "GPT 5.4 Live",
            type: "llm",
            caps: { vision: true, reasoning: true, unknownCap: true },
          },
          {
            providerAlias: "openai",
            id: "text-embedding-4",
            type: "embedding",
          },
        ],
      }),
    }));
    expect(firstRes.status).toBe(200);
    expect(await firstRes.json()).toEqual({ success: true, addedCount: 2, updatedCount: 0 });

    // Update capabilities and convert custom llm model to stt
    const putRes = await customModelsRoute.PUT(new Request("http://localhost/api/models/custom", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerAlias: "openai",
        id: "gpt-5.4-live",
        previousType: "llm",
        type: "stt",
        caps: { vision: false, reasoning: false },
      }),
    }));
    expect(putRes.status).toBe(200);

    const stored = await getCustomModels();
    const gpt54 = stored.filter((m: any) => m.id === "gpt-5.4-live" && m.providerAlias === "openai");
    expect(gpt54).toHaveLength(1);
    expect(gpt54[0]).toMatchObject({
      providerAlias: "openai",
      id: "gpt-5.4-live",
      type: "stt",
      caps: { vision: false, reasoning: false },
    });

    // Apply built-in capability + token limit overrides and verify /api/models + /v1/models
    const builtInPutRes = await customModelsRoute.PUT(new Request("http://localhost/api/models/custom", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerAlias: "glm-cn",
        id: "glm-5.3",
        type: "llm",
        isBuiltIn: true,
        caps: { vision: true, reasoning: false, contextWindow: 512000, maxOutput: 32768 },
      }),
    }));
    expect(builtInPutRes.status).toBe(200);

    const modelsRes = await modelsRoute.GET();
    const modelsJson = await modelsRes.json();
    const glm53 = modelsJson.models.find((m: any) => m.fullModel === "glm-cn/glm-5.3");
    expect(glm53).toBeDefined();
    expect(glm53.caps.vision).toBe(true);
    expect(glm53.caps.reasoning).toBe(false);
    expect(glm53.caps.contextWindow).toBe(512000);
    expect(glm53.caps.maxOutput).toBe(32768);

    // Custom LLM model limits also propagate through /api/models and /v1/models
    await customModelsRoute.POST(new Request("http://localhost/api/models/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        providerAlias: "openai",
        id: "gpt-custom-limit",
        type: "llm",
        caps: { vision: true, reasoning: false, contextWindow: 300000, maxOutput: 16384 },
      }),
    }));
    const v1List = await v1ModelsRoute.buildModelsList(["llm"]);
    const customV1 = v1List.find((m: any) => m.id === "openai/gpt-custom-limit");
    expect(customV1).toMatchObject({
      id: "openai/gpt-custom-limit",
      context_length: 300000,
      max_completion_tokens: 16384,
      capabilities: { vision: true, reasoning: false, contextWindow: 300000, maxOutput: 16384 },
    });
  });
});

describe("built-in model deletion & restore (/api/models/deleted)", () => {
  it("hides deleted models from /api/models and /v1/models, clears disabled flag, and restores when re-added", async () => {
    await disabledModelsRoute.POST(new Request("http://localhost/api/models/disabled", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providerAlias: "glm-cn", ids: ["glm-4.7"] }),
    }));

    const delRes = await deletedModelsRoute.POST(new Request("http://localhost/api/models/deleted", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providerAlias: "glm-cn", ids: ["glm-4.7"] }),
    }));
    expect(delRes.status).toBe(200);

    const disabledRes = await disabledModelsRoute.GET(
      new Request("http://localhost/api/models/disabled?providerAlias=glm-cn"),
    );
    expect((await disabledRes.json()).ids).not.toContain("glm-4.7");

    const deletedRes = await deletedModelsRoute.GET(
      new Request("http://localhost/api/models/deleted?providerAlias=glm-cn"),
    );
    expect((await deletedRes.json()).ids).toContain("glm-4.7");

    const apiModelsJson = await (await modelsRoute.GET()).json();
    expect(apiModelsJson.models.some((m: any) => m.fullModel === "glm-cn/glm-4.7")).toBe(false);

    const v1List = await v1ModelsRoute.buildModelsList(["llm"]);
    expect(v1List.some((m: any) => m.id === "glm-cn/glm-4.7")).toBe(false);

    // Re-adding via custom models automatically clears the deleted marker
    await customModelsRoute.POST(new Request("http://localhost/api/models/custom", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ providerAlias: "glm-cn", id: "glm-4.7", type: "llm" }),
    }));

    const deletedAfter = await (await deletedModelsRoute.GET(
      new Request("http://localhost/api/models/deleted?providerAlias=glm-cn"),
    )).json();
    expect(deletedAfter.ids).not.toContain("glm-4.7");
  });
});

describe("suggested-models openai filter", () => {
  it("maps standard openai models array cleanly", () => {
    expect(FILTERS.openai([
      { id: "model-a", name: "Model A", context_length: 128000 },
      { id: "", name: "Invalid" },
    ])).toEqual([
      { id: "model-a", name: "Model A", contextLength: 128000 },
    ]);
  });
});
