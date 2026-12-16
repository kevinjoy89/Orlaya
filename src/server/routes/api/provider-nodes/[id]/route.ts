import { jsonResponse } from "@/server/response";
import { deleteProviderConnectionsByProvider, deleteProviderNode, getProviderConnections, getProviderNodeById, updateProviderConnection, updateProviderNode } from "@/models";
import { isNodeUrlAllowed } from "@/server/nodeUrlGuard.js";
import { dropAntigravityQuotaState } from "@/server/inference/services/antigravityQuota.js";

// PUT /api/provider-nodes/[id] - Update provider node
export async function PUT(request, { params }: any) {
  try {
    const { id } = await params;
    const body = await request.json();
    const { name, prefix, apiType, baseUrl } = body;
    const node = await getProviderNodeById(id);

    if (!node) {
      return jsonResponse({ error: "Provider node not found" }, { status: 404 });
    }

    if (!name?.trim()) {
      return jsonResponse({ error: "Name is required" }, { status: 400 });
    }

    if (!prefix?.trim()) {
      return jsonResponse({ error: "Prefix is required" }, { status: 400 });
    }

    // Only validate apiType for OpenAI Compatible nodes
    if (node.type === "openai-compatible" && (!apiType || !["chat", "responses"].includes(apiType))) {
      return jsonResponse({ error: "Invalid OpenAI compatible API type" }, { status: 400 });
    }

    if (!baseUrl?.trim()) {
      return jsonResponse({ error: "Base URL is required" }, { status: 400 });
    }

    // Same write-time SSRF check as POST: an updated node URL is fetched
    // server-side by every executor, so a remote session must not plant one
    if (!await isNodeUrlAllowed(request, baseUrl.trim())) {
      return jsonResponse({ error: "URL not allowed" }, { status: 400 });
    }

    let sanitizedBaseUrl = baseUrl.trim();
    
    // Sanitize Base URL for Anthropic Compatible
    if (node.type === "anthropic-compatible") {
      sanitizedBaseUrl = sanitizedBaseUrl.replace(/\/$/, "");
      if (sanitizedBaseUrl.endsWith("/messages")) {
        sanitizedBaseUrl = sanitizedBaseUrl.slice(0, -9); // remove /messages
      }
    }

    // Sanitize Base URL for Custom Embedding (strip trailing slash and /embeddings)
    if (node.type === "custom-embedding") {
      sanitizedBaseUrl = sanitizedBaseUrl.replace(/\/$/, "");
      if (sanitizedBaseUrl.endsWith("/embeddings")) {
        sanitizedBaseUrl = sanitizedBaseUrl.slice(0, -"/embeddings".length);
      }
    }

    const updates = {
      name: name.trim(),
      prefix: prefix.trim(),
      baseUrl: sanitizedBaseUrl,
    };

    if (node.type === "openai-compatible") {
      (updates as any).apiType = apiType;
    }

    const updated = await updateProviderNode(id, updates);

    const connections = await getProviderConnections({ provider: id });
    await Promise.all(connections.map((connection) => (
      updateProviderConnection(connection.id, {
        providerSpecificData: {
          ...(connection.providerSpecificData || {}),
          prefix: prefix.trim(),
          apiType: node.type === "openai-compatible" ? apiType : undefined,
          baseUrl: sanitizedBaseUrl,
          nodeName: updated.name,
        }
      })
    )));

    return jsonResponse({ node: updated });
  } catch (error) {
    console.log("Error updating provider node:", error);
    return jsonResponse({ error: "Failed to update provider node" }, { status: 500 });
  }
}

// DELETE /api/provider-nodes/[id] - Delete provider node and its connections
export async function DELETE(request, { params }: any) {
  try {
    const { id } = await params;
    const node = await getProviderNodeById(id);

    if (!node) {
      return jsonResponse({ error: "Provider node not found" }, { status: 404 });
    }

    // Collect the connection ids before the cascade delete so their in-memory
    // quota state can be dropped too; afterwards the ids are unrecoverable
    const doomed = await getProviderConnections({ provider: id });
    await deleteProviderConnectionsByProvider(id);
    await deleteProviderNode(id);
    for (const connection of doomed || []) {
      dropAntigravityQuotaState(connection?.id);
    }

    return jsonResponse({ success: true });
  } catch (error) {
    console.log("Error deleting provider node:", error);
    return jsonResponse({ error: "Failed to delete provider node" }, { status: 500 });
  }
}
