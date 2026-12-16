// Ensure proxyFetch is loaded to patch globalThis.fetch
import "engine/index.js";

import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { getUsageForProvider } from "engine/services/usage.js";
import { classifyQuotaNote } from "engine/services/usage/shared.js";
import { isUnrecoverableRefreshError } from "engine/services/tokenRefresh.js";
import { getExecutor } from "engine/executors/index.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { USAGE_APIKEY_PROVIDERS } from "@/shared/constants/providers";
import {
  createFuntokenFallbackScanner,
  createOpenMindsFallbackScanner,
  createXingchiFallbackScanner,
  persistBrowserSessionCredentials,
} from "@/server/quota/funtokenSessionSync";

// Detect auth-expired messages returned by usage providers instead of throwing
const AUTH_EXPIRED_PATTERNS = ["expired", "authentication", "unauthorized", "401", "re-authorize"];
function isAuthExpiredMessage(usage) {
  if (!usage?.message) return false;
  const msg = usage.message.toLowerCase();
  return AUTH_EXPIRED_PATTERNS.some((p) => msg.includes(p));
}

/**
 * Refresh credentials using executor and update database
 * @param {boolean} force - Skip needsRefresh check and always attempt refresh
 * @returns Promise<{ connection, refreshed: boolean }>
 */
export async function refreshAndUpdateCredentials(connection, force = false, proxyOptions = null) {
  // Re-read latest tokens: OpenAI rotates the refresh token on every refresh, and
  // refreshing with a stale snapshot (reuse) revokes the whole session → account logout.
  const latest = connection.id ? await getProviderConnectionById(connection.id) : null;
  if (latest) connection = latest;

  const executor = getExecutor(connection.provider);

  // Build credentials object from connection
  const credentials = {
    accessToken: connection.accessToken,
    refreshToken: connection.refreshToken,
    idToken: connection.idToken,
    expiresAt: connection.expiresAt || connection.tokenExpiresAt,
    lastRefreshAt: connection.lastRefreshAt,
    connectionId: connection.id,
    providerSpecificData: connection.providerSpecificData,
    // For GitHub
    copilotToken: connection.providerSpecificData?.copilotToken,
    copilotTokenExpiresAt: connection.providerSpecificData?.copilotTokenExpiresAt,
  };

  // Check if refresh is needed (skip when force=true)
  const needsRefresh = force || executor.needsRefresh(credentials);

  if (!needsRefresh) {
    return { connection, refreshed: false };
  }

  // Use executor's refreshCredentials method (with optional proxy)
  const refreshResult = await executor.refreshCredentials(credentials, console, proxyOptions);

  // Refresh token reused/invalidated — token family is revoked; do not continue with the dead token.
  if (refreshResult && isUnrecoverableRefreshError(refreshResult)) {
    throw new Error("Refresh token invalid or reused. Please re-authorize the connection.");
  }

  if (!refreshResult) {
    // Refresh failed but we still have an accessToken — try with existing token
    if (connection.accessToken) {
      return { connection, refreshed: false };
    }
    throw new Error("Failed to refresh credentials. Please re-authorize the connection.");
  }

  // Build update object
  const now = new Date().toISOString();
  const updateData = {
    updatedAt: now,
  };

  // Update accessToken if present
  if (refreshResult.accessToken) {
    (updateData as any).accessToken = refreshResult.accessToken;
  }

  // Update refreshToken if present
  if (refreshResult.refreshToken) {
    (updateData as any).refreshToken = refreshResult.refreshToken;
  }

  if (refreshResult.idToken) {
    (updateData as any).idToken = refreshResult.idToken;
  }

  if (refreshResult.lastRefreshAt) {
    (updateData as any).lastRefreshAt = refreshResult.lastRefreshAt;
  }

  // Update token expiry
  if (refreshResult.expiresIn) {
    (updateData as any).expiresAt = new Date(Date.now() + refreshResult.expiresIn * 1000).toISOString();
    (updateData as any).expiresIn = refreshResult.expiresIn;
  } else if (refreshResult.expiresAt) {
    (updateData as any).expiresAt = refreshResult.expiresAt;
  }

  // Handle provider-specific data (copilotToken for GitHub, etc.)
  const providerSpecificUpdates = {
    ...(refreshResult.providerSpecificData || {}),
    ...(refreshResult.copilotToken ? { copilotToken: refreshResult.copilotToken } : {}),
    ...(refreshResult.copilotTokenExpiresAt ? { copilotTokenExpiresAt: refreshResult.copilotTokenExpiresAt } : {}),
  };
  if (Object.keys(providerSpecificUpdates).length > 0) {
    (updateData as any).providerSpecificData = {
      ...(connection.providerSpecificData || {}),
      ...providerSpecificUpdates,
    };
  }

  // Update database
  await updateProviderConnection(connection.id, updateData);

  // Return updated connection
  const updatedConnection = {
    ...connection,
    ...updateData,
    providerSpecificData: (updateData as any).providerSpecificData || connection.providerSpecificData,
  };

  return {
    connection: updatedConnection,
    refreshed: true,
  };
}

/**
 * GET /api/usage/[connectionId] - Get usage data for a specific connection
 */
export async function GET(request, { params }: any) {
  let connection;
  try {
    const { connectionId } = await params;
    const force = new URL(request.url).searchParams.get("force") === "1";


    // Get connection from database
    connection = await getProviderConnectionById(connectionId);
    if (!connection) {
      return Response.json({ error: "Connection not found" }, { status: 404 });
    }

    // Allow OAuth connections, plus whitelisted apikey providers (glm/minimax/kiro/...)
    // Kiro's headless api-key flow persists authType "api_key" (underscore) while
    // generic apikey providers persist "apikey" — accept both spellings here.
    const isOAuth = connection.authType === "oauth";
    const isApikeyAuth =
      connection.authType === "apikey" || connection.authType === "api_key";
    const isApikeyEligible =
      isApikeyAuth && USAGE_APIKEY_PROVIDERS.includes(connection.provider);

    if (!isOAuth && !isApikeyEligible) {
      return Response.json({ message: "Usage not available for this connection" });
    }

    // Resolve connection proxy config; force strictProxy=false so quota/refresh fall back to direct on failure
    const proxyConfig = await resolveConnectionProxyConfig(connection.providerSpecificData);
    const proxyOptions = {
      connectionProxyEnabled: proxyConfig.connectionProxyEnabled === true,
      connectionProxyUrl: proxyConfig.connectionProxyUrl || "",
      connectionNoProxy: proxyConfig.connectionNoProxy || "",
      vercelRelayUrl: proxyConfig.vercelRelayUrl || "",
      strictProxy: false,
    };

    // Refresh credentials only for OAuth connections (apikey has no token refresh)
    if (isOAuth) {
      try {
        const result = await refreshAndUpdateCredentials(connection, false, proxyOptions);
        connection = result.connection;
      } catch (refreshError) {
        console.error("[Usage API] Credential refresh failed:", refreshError);
        return Response.json({
          error: `Credential refresh failed: ${refreshError.message}`
        }, { status: 401 });
      }
    }

    // Fetch usage from provider API
    const usageOptions: Record<string, unknown> = { force };
    if (connection.provider === "funtoken-api") {
      usageOptions.fallbackScanSession = createFuntokenFallbackScanner(
        connection.providerSpecificData?.funtokenUserId,
      );
    } else if (connection.provider === "xingchiapi") {
      usageOptions.fallbackScanSession = createXingchiFallbackScanner(
        connection.providerSpecificData?.xingchiUserId,
      );
    } else if (connection.provider === "openminds") {
      usageOptions.fallbackScanSession = createOpenMindsFallbackScanner(
        connection.providerSpecificData?.openmindsUserId,
      );
    }
    let usage = await getUsageForProvider(connection, proxyOptions, usageOptions);

    // If provider returned an auth-expired message instead of throwing,
    // force-refresh token and retry once (OAuth only)
    if (isOAuth && isAuthExpiredMessage(usage) && connection.refreshToken) {
      try {
        const retryResult = await refreshAndUpdateCredentials(connection, true, proxyOptions);
        connection = retryResult.connection;
        usage = await getUsageForProvider(connection, proxyOptions, usageOptions);
      } catch (retryError) {
        console.warn(`[Usage] ${connection.provider}: force refresh failed: ${retryError.message}`);
      }
    }

    if (
      (connection.provider === "funtoken-api" ||
        connection.provider === "xingchiapi" ||
        connection.provider === "openminds") &&
      usage?.updatedCredentials
    ) {
      await persistBrowserSessionCredentials(connection.id, usage.updatedCredentials).catch((err) => {
        console.warn(`[Usage] ${connection.provider} session sync failed: ${err?.message || err}`);
      });
    }

    const emailBackfillProviders = new Set(["u1s1", "u1s1-cn", "xingchiapi", "openminds"]);
    if (emailBackfillProviders.has(connection.provider) && usage?.quotas) {
      const rawEmail =
        typeof usage?.raw?.email === "string" && usage.raw.email.trim()
          ? usage.raw.email.trim()
          : null;
      if (rawEmail && connection.email !== rawEmail) {
        await updateProviderConnection(connection.id, { email: rawEmail }).catch((err) => {
          console.warn(`[Usage] ${connection.provider} email backfill failed: ${err?.message || err}`);
        });
      }
    }

    const publicUsage = { ...((usage || {}) as Record<string, any>) };
    delete publicUsage.updatedCredentials;
    return Response.json({
      ...publicUsage,
      noteType: publicUsage?.noteType || classifyQuotaNote(publicUsage?.message),
    });
  } catch (error) {
    const provider = connection?.provider ?? "unknown";
    console.warn(`[Usage] ${provider}: ${error.message}`);
    return Response.json({ error: error.message }, { status: 500 });
  }
}
