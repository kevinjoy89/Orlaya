import { validate as isUuid, version as uuidVersion } from "uuid";
import { jsonResponse } from "@/server/response";
import { createProviderNode, getProviderNodes } from "@/models";
import { OPENAI_COMPATIBLE_PREFIX, ANTHROPIC_COMPATIBLE_PREFIX, CUSTOM_EMBEDDING_PREFIX } from "@/shared/constants/providers";
import { generateId } from "@/shared/utils";
import { isNodeUrlAllowed } from "@/server/nodeUrlGuard.js";


const OPENAI_COMPATIBLE_DEFAULTS = {
  baseUrl: "https://api.openai.com/v1",
};

const ANTHROPIC_COMPATIBLE_DEFAULTS = {
  baseUrl: "https://api.anthropic.com/v1",
};

const CUSTOM_EMBEDDING_DEFAULTS = {
  baseUrl: "https://api.openai.com/v1",
};

// GET /api/provider-nodes - List all provider nodes
export async function GET() {
  try {
    const nodes = await getProviderNodes();
    return jsonResponse({ nodes });
  } catch (error) {
    console.log("Error fetching provider nodes:", error);
    return jsonResponse({ error: "Failed to fetch provider nodes" }, { status: 500 });
  }
}

// POST /api/provider-nodes - Create provider node
export async function POST(request) {
  try {
    const body = await request.json();
    const { name, prefix, apiType, baseUrl, type, requestId } = body;

    if (requestId !== undefined && (!isUuid(requestId) || uuidVersion(requestId) !== 4)) {
      return jsonResponse({ error: "Invalid request ID" }, { status: 400 });
    }

    if (!name?.trim()) {
      return jsonResponse({ error: "Name is required" }, { status: 400 });
    }

    if (!prefix?.trim()) {
      return jsonResponse({ error: "Prefix is required" }, { status: 400 });
    }

    // Determine type
    const nodeType = type || "openai-compatible";

    // A stored node baseUrl is fetched server-side by every executor and by the
    // provider validation routes; reject internal targets at write time so a
    // remote session cannot plant one. Local callers keep self-hosted nodes.
    if (baseUrl && !await isNodeUrlAllowed(request, String(baseUrl).trim())) {
      return jsonResponse({ error: "URL not allowed" }, { status: 400 });
    }

    const apiKey = body.apiKey?.trim();
    const firstKey = apiKey ? { apiKey, defaultModel: body.defaultModel?.trim() || undefined } : undefined;

    if (nodeType === "openai-compatible") {
      if (!apiType || !["chat", "responses"].includes(apiType)) {
        return jsonResponse({ error: "Invalid OpenAI compatible API type" }, { status: 400 });
      }

      const node = await createProviderNode({
        id: `${OPENAI_COMPATIBLE_PREFIX}${apiType}-${generateId()}`,
        type: "openai-compatible",
        prefix: prefix.trim(),
        apiType,
        baseUrl: (baseUrl || OPENAI_COMPATIBLE_DEFAULTS.baseUrl).trim(),
        name: name.trim(),
      }, firstKey, requestId);
      if (!node) return jsonResponse({ error: "Draft conflict" }, { status: 409 });
      return jsonResponse({ node }, { status: 201 });
    }

    if (nodeType === "custom-embedding") {
      // Strip trailing slash and /embeddings if user pasted full endpoint
      let sanitizedBaseUrl = (baseUrl || CUSTOM_EMBEDDING_DEFAULTS.baseUrl).trim().replace(/\/$/, "");
      if (sanitizedBaseUrl.endsWith("/embeddings")) {
        sanitizedBaseUrl = sanitizedBaseUrl.slice(0, -"/embeddings".length);
      }

      const node = await createProviderNode({
        id: `${CUSTOM_EMBEDDING_PREFIX}${generateId()}`,
        type: "custom-embedding",
        prefix: prefix.trim(),
        baseUrl: sanitizedBaseUrl,
        name: name.trim(),
      });
      return jsonResponse({ node }, { status: 201 });
    }

    if (nodeType === "anthropic-compatible") {
      // Sanitize Base URL: remove trailing slash, and remove trailing /messages if user added it
      // This prevents double-appending /messages at runtime
      let sanitizedBaseUrl = (baseUrl || ANTHROPIC_COMPATIBLE_DEFAULTS.baseUrl).trim().replace(/\/$/, "");
      if (sanitizedBaseUrl.endsWith("/messages")) {
        sanitizedBaseUrl = sanitizedBaseUrl.slice(0, -9); // remove /messages
      }

      const node = await createProviderNode({
        id: `${ANTHROPIC_COMPATIBLE_PREFIX}${generateId()}`,
        type: "anthropic-compatible",
        prefix: prefix.trim(),
        baseUrl: sanitizedBaseUrl,
        name: name.trim(),
      }, firstKey, requestId);
      if (!node) return jsonResponse({ error: "Draft conflict" }, { status: 409 });
      return jsonResponse({ node }, { status: 201 });
    }

    return jsonResponse({ error: "Invalid provider node type" }, { status: 400 });
  } catch {
    return jsonResponse({ error: "Failed to create provider node" }, { status: 500 });
  }
}
