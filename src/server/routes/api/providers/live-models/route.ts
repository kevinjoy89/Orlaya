import { jsonResponse } from "@/server/response";
import { getProviderConnectionById, getProviderConnections } from "@/models";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import {
  fetchPublicProviderModels,
  normalizeLiveCatalogModels,
  resolveModelsForConnection,
} from "@/server/providers/liveModels";

/**
 * GET /api/providers/live-models - Fetch live models for a built-in provider
 * using either an active connection or its public modelsFetcher catalog
 */
export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url);
    const providerId = (searchParams.get("providerId") || "").trim();
    const connectionId = (searchParams.get("connectionId") || "").trim();

    if (!providerId) {
      return jsonResponse({ error: "providerId is required" }, { status: 400 });
    }

    const providerInfo = (AI_PROVIDERS as Record<string, any>)[providerId];
    if (!providerInfo) {
      return jsonResponse({ error: `Unknown provider: ${providerId}` }, { status: 404 });
    }

    let targetConnection: any = null;
    if (connectionId) {
      targetConnection = await getProviderConnectionById(connectionId);
      if (!targetConnection) {
        return jsonResponse({ error: "Connection not found" }, { status: 404 });
      }
      if (targetConnection.provider !== providerId) {
        return jsonResponse({ error: "Connection does not belong to this provider" }, { status: 400 });
      }
    } else {
      const connections = await getProviderConnections({ provider: providerId, isActive: true });
      targetConnection = connections[0] || null;
    }

    if (targetConnection) {
      const result = await resolveModelsForConnection(targetConnection, request);
      const body = result.body as any;
      if (result.status >= 400 || !("models" in body)) {
        return jsonResponse(body, { status: result.status });
      }
      const models = normalizeLiveCatalogModels(providerId, body.models || []);
      return jsonResponse({
        provider: providerId,
        source: "connection",
        connectionId: targetConnection.id,
        connectionName: targetConnection.name || targetConnection.email || targetConnection.id,
        models,
        ...(body.warning ? { warning: body.warning } : {}),
      });
    }

    if (providerInfo.modelsFetcher?.url) {
      const result = await fetchPublicProviderModels(providerId, request);
      const body = result.body as any;
      if (result.status >= 400 || !("models" in body)) {
        return jsonResponse(body, { status: result.status });
      }
      const models = normalizeLiveCatalogModels(providerId, body.models || []);
      return jsonResponse({
        provider: providerId,
        source: "public",
        models,
      });
    }

    return jsonResponse(
      { error: "Add an active connection to fetch the latest models for this provider." },
      { status: 400 },
    );
  } catch (error) {
    console.log("Error fetching live provider models:", error);
    return jsonResponse({ error: "Failed to fetch live models" }, { status: 500 });
  }
}
