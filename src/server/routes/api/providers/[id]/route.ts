import { jsonResponse, NO_STORE_HEADERS } from "@/server/response";
import {
  getProviderConnectionById,
  getProxyPoolById,
  updateProviderConnection,
  deleteProviderConnection,
} from "@/models";
import { toProviderConnectionResponse, usesAwsCredentialForm } from "@/lib/providerConnectionResponse";
import { isNodeUrlAllowed, isAwsRegionAllowed } from "@/server/nodeUrlGuard.js";
import { dropAntigravityQuotaState } from "@/server/inference/services/antigravityQuota.js";

function normalizeProxyConfig(body = {}) {
  const hasAnyProxyField =
    Object.prototype.hasOwnProperty.call(body, "connectionProxyEnabled") ||
    Object.prototype.hasOwnProperty.call(body, "connectionProxyUrl") ||
    Object.prototype.hasOwnProperty.call(body, "connectionNoProxy");

  if (!hasAnyProxyField) return { hasAnyProxyField: false };

  const enabled = (body as any)?.connectionProxyEnabled === true;
  const url = typeof (body as any)?.connectionProxyUrl === "string" ? (body as any).connectionProxyUrl.trim() : "";
  const noProxy = typeof (body as any)?.connectionNoProxy === "string" ? (body as any).connectionNoProxy.trim() : "";

  if (enabled && !url) {
    return {
      hasAnyProxyField: true,
      error: "Connection proxy URL is required when connection proxy is enabled",
    };
  }

  return {
    hasAnyProxyField: true,
    connectionProxyEnabled: enabled,
    connectionProxyUrl: url,
    connectionNoProxy: noProxy,
  };
}

async function normalizeProxyPoolUpdate(proxyPoolIdInput) {
  if (proxyPoolIdInput === undefined) {
    return { hasProxyPoolField: false, proxyPoolId: null };
  }

  if (proxyPoolIdInput === null || proxyPoolIdInput === "" || proxyPoolIdInput === "__none__") {
    return { hasProxyPoolField: true, proxyPoolId: null };
  }

  const proxyPoolId = String(proxyPoolIdInput).trim();
  if (!proxyPoolId) {
    return { hasProxyPoolField: true, proxyPoolId: null };
  }

  const proxyPool = await getProxyPoolById(proxyPoolId);
  if (!proxyPool) {
    return { hasProxyPoolField: true, error: "Proxy pool not found" };
  }

  return { hasProxyPoolField: true, proxyPoolId };
}

function shouldMergeProviderSpecificData(existing, incoming, hasLegacyProxy, hasProxyPoolField) {
  return existing !== undefined || incoming !== undefined || hasLegacyProxy || hasProxyPoolField;
}

// GET /api/providers/[id] - Get single connection
export async function GET(request, { params }: any) {
  try {
    const { id } = await params;
    const connection = await getProviderConnectionById(id);

    if (!connection) {
      return jsonResponse({ error: "Connection not found" }, { status: 404 });
    }

    return jsonResponse({ connection: toProviderConnectionResponse(connection) }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.log("Error fetching connection:", error);
    return jsonResponse({ error: "Failed to fetch connection" }, { status: 500 });
  }
}

// PUT /api/providers/[id] - Update connection
export async function PUT(request, { params }: any) {
  try {
    const { id } = await params;
    const body = await request.json();
    const {
      name,
      priority,
      globalPriority,
      defaultModel,
      isActive,
      apiKey,
      testStatus,
      lastError,
      lastErrorAt,
      providerSpecificData
    } = body;

    const existing = await getProviderConnectionById(id);
    if (!existing) {
      return jsonResponse({ error: "Connection not found" }, { status: 404 });
    }

    const proxyConfig = normalizeProxyConfig(body);
    if (proxyConfig.error) {
      return jsonResponse({ error: proxyConfig.error }, { status: 400 });
    }

    const proxyPoolResult = await normalizeProxyPoolUpdate(body.proxyPoolId);
    if (proxyPoolResult.error) {
      return jsonResponse({ error: proxyPoolResult.error }, { status: 400 });
    }

    const updateData = {};
    if (name !== undefined) (updateData as any).name = name;
    if (priority !== undefined) (updateData as any).priority = priority;
    if (globalPriority !== undefined) (updateData as any).globalPriority = globalPriority;
    if (defaultModel !== undefined) (updateData as any).defaultModel = defaultModel;
    if (isActive !== undefined) (updateData as any).isActive = isActive;
    if (apiKey && existing.authType === "apikey") (updateData as any).apiKey = apiKey;
    if (testStatus !== undefined) (updateData as any).testStatus = testStatus;
    if (lastError !== undefined) (updateData as any).lastError = lastError;
    if (lastErrorAt !== undefined) (updateData as any).lastErrorAt = lastErrorAt;

    if (
      shouldMergeProviderSpecificData(
        existing.providerSpecificData,
        providerSpecificData,
        proxyConfig.hasAnyProxyField,
        proxyPoolResult.hasProxyPoolField
      )
    ) {
      const incomingProviderSpecificData = { ...(providerSpecificData || {}) };
      const isAwsCredential = usesAwsCredentialForm(existing.provider);
      // The edit form cannot read the stored token back. An empty password field means
      // keep the saved credential; null explicitly removes it.
      if (isAwsCredential && incomingProviderSpecificData.sessionToken === "") {
        delete incomingProviderSpecificData.sessionToken;
      }
      const mergedPsd = {
        ...(existing.providerSpecificData || {}),
        ...incomingProviderSpecificData,
      };
      // An updated baseUrl is fetched server-side by the chat executors and the
      // provider validation routes, so reject internal targets at write time
      if (!await isNodeUrlAllowed(request, (mergedPsd as any).baseUrl)) {
        return jsonResponse({ error: "URL not allowed" }, { status: 400 });
      }
      // region / profileArn are interpolated into AWS hostnames, so an invalid
      // value must not be stored in the first place
      if ((mergedPsd as any).region !== undefined && !isAwsRegionAllowed((mergedPsd as any).region)) {
        return jsonResponse({ error: "Invalid AWS region" }, { status: 400 });
      }
      (updateData as any).providerSpecificData = mergedPsd;
      if (isAwsCredential && incomingProviderSpecificData.sessionToken === null) {
        delete (updateData as any).providerSpecificData.sessionToken;
      }
      if (
        existing.provider === "xingchiapi" ||
        existing.provider === "openminds" ||
        existing.provider === "funtoken-api" ||
        existing.provider === "u1s1" ||
        existing.provider === "u1s1-cn"
      ) {
        // Clear stale daily check-in markers whenever the dashboard JWT is replaced or removed
        const nextToken = incomingProviderSpecificData.accessToken;
        if (nextToken === null) {
          delete (updateData as any).providerSpecificData.accessToken;
          delete (updateData as any).providerSpecificData.refreshToken;
          delete (updateData as any).providerSpecificData.funtokenDeviceId;
          delete (updateData as any).providerSpecificData.funtokenUserId;
          delete (updateData as any).providerSpecificData.funtokenUsername;
          delete (updateData as any).providerSpecificData.xingchiUserId;
          delete (updateData as any).providerSpecificData.xingchiUsername;
          delete (updateData as any).providerSpecificData.openmindsUserId;
          delete (updateData as any).providerSpecificData.openmindsUsername;
          delete (updateData as any).providerSpecificData.u1s1UserId;
          delete (updateData as any).providerSpecificData.u1s1Username;
          (updateData as any).providerSpecificData.lastCheckinDate = null;
          (updateData as any).providerSpecificData.lastCheckinMessage = null;
          (updateData as any).providerSpecificData.lastCheckinOk = null;
        } else if (
          typeof nextToken === "string" &&
          nextToken.trim() &&
          nextToken.trim() !== (existing.providerSpecificData as any)?.accessToken
        ) {
          (updateData as any).providerSpecificData.accessToken = nextToken.trim();
          (updateData as any).providerSpecificData.lastCheckinDate = null;
          (updateData as any).providerSpecificData.lastCheckinMessage = null;
          (updateData as any).providerSpecificData.lastCheckinOk = null;
        }
      }

      if (proxyConfig.hasAnyProxyField) {
        (updateData as any).providerSpecificData.connectionProxyEnabled = proxyConfig.connectionProxyEnabled;
        (updateData as any).providerSpecificData.connectionProxyUrl = proxyConfig.connectionProxyUrl;
        (updateData as any).providerSpecificData.connectionNoProxy = proxyConfig.connectionNoProxy;
      }

    if (proxyPoolResult.hasProxyPoolField) {
        if (proxyPoolResult.proxyPoolId === null) {
          delete (updateData as any).providerSpecificData.proxyPoolId;
        } else {
          (updateData as any).providerSpecificData.proxyPoolId = proxyPoolResult.proxyPoolId;
        }
      }
    }

    // Adding a real inference API key upgrades a quota-only browser connection
    if (typeof apiKey === "string" && apiKey.trim() && existing.authType === "apikey" && existing.providerSpecificData?.quotaOnly) {
      const nextPsd = {
        ...((updateData as any).providerSpecificData || existing.providerSpecificData || {}),
      };
      delete nextPsd.quotaOnly;
      (updateData as any).providerSpecificData = nextPsd;
    }

    const updated = await updateProviderConnection(id, updateData);

    return jsonResponse({ connection: toProviderConnectionResponse(updated) });
  } catch (error) {
    console.log("Error updating connection:", error);
    return jsonResponse({ error: "Failed to update connection" }, { status: 500 });
  }
}

// DELETE /api/providers/[id] - Delete connection
export async function DELETE(request, { params }: any) {
  try {
    const { id } = await params;

    const deleted = await deleteProviderConnection(id);
    if (!deleted) {
      return jsonResponse({ error: "Connection not found" }, { status: 404 });
    }

    // The connection is gone, so its in-memory quota snapshot and strike
    // history can never be read again — drop them instead of leaking
    dropAntigravityQuotaState(id);

    return jsonResponse({ message: "Connection deleted successfully" });
  } catch (error) {
    console.log("Error deleting connection:", error);
    return jsonResponse({ error: "Failed to delete connection" }, { status: 500 });
  }
}
