import { getProviderConnectionById, getSettings, updateSettings } from "@/lib/db/index.js";
import { jsonResponse, NO_STORE_HEADERS } from "@/server/response";
import { GET as listProviders } from "@/server/routes/api/providers/client/route";
import { GET as readUsage } from "@/server/routes/api/usage/[connectionId]/route";
import { getConnectionLabel } from "@/panel/pages/dashboard/usage/components/ProviderLimits/utils";
import { sanitizeProviderQuota } from "@/panel/pages/quick-panel/quota/sources";
import { maskAccountLabel } from "@/shared/quickPanel/accountLabel";

/**
 * Return only panel data and prevent browser caching of account information
 * @param data Projected response
 * @param status HTTP status code
 * @return Private JSON response
 */
function reply(data: unknown, status = 200) {
  return jsonResponse(data, { status, headers: NO_STORE_HEADERS });
}

/**
 * Project dashboard data before it crosses the restricted window boundary
 * @param request Panel preference, connection list or quota request
 * @return Display fields or a fixed error code without provider diagnostics
 */
export async function GET(request: Request): Promise<Response> {
  try {
    const { searchParams } = new URL(request.url);
    const id = searchParams.get("connectionId");
    if (id) {
      const connection = await getProviderConnectionById(id);
      if (!connection) return reply({ error: "not_found" }, 404);
      const response = await readUsage(request, { params: { connectionId: id } });
      if (!response.ok) return reply({ error: "quota_unavailable" }, response.status);
      return reply(sanitizeProviderQuota(connection.provider, await response.json()));
    }
    const settings = await getSettings();
    const masked = settings.maskAccountInfo !== false;
    if (searchParams.has("preferences")) {
      const stars = Array.isArray(settings.quotaWatchlist) ? settings.quotaWatchlist : [];
      return reply({ maskAccountInfo: masked, quotaWatchlist: stars.filter((id: unknown) => typeof id === "string") });
    }
    const response = await listProviders(new Request(new URL("/api/providers/client?all=1", request.url)));
    if (!response.ok) return reply({ error: "providers_unavailable" }, response.status);
    const { connections } = await response.json();
    return reply({ connections: connections.map((row: Record<string, unknown>) => {
      const label = getConnectionLabel(row);
      return {
        id: row.id, provider: row.provider, authType: row.authType, isActive: row.isActive !== false,
        name: masked ? maskAccountLabel(label) : label,
      };
    }) });
  } catch {
    return reply({ error: "quota_unavailable" }, 500);
  }
}

/**
 * Update only the shared star list without returning unrelated gateway settings
 * @param request Selected project identifiers
 * @return Acknowledgement without the underlying configuration
 */
export async function PATCH(request: Request): Promise<Response> {
  try {
    const stars = (await request.json())?.quotaWatchlist;
    if (!Array.isArray(stars) || !stars.every(id => typeof id === "string" && id.trim())) {
      return reply({ error: "invalid_watchlist" }, 400);
    }
    await updateSettings({ quotaWatchlist: stars });
    return reply({ ok: true });
  } catch {
    return reply({ error: "watchlist_unavailable" }, 500);
  }
}
