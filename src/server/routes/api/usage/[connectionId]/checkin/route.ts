// Ensure proxyFetch is loaded to patch globalThis.fetch
import "engine/index.js";

import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { checkinXingchiapi } from "engine/services/usage/xingchiapi.js";
import { checkinOpenMinds } from "engine/services/usage/openminds.js";
import {
  checkinFuntoken,
  type FuntokenUpdatedCredentials,
} from "engine/services/usage/funtoken-api.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import {
  createFuntokenFallbackScanner,
  createOpenMindsFallbackScanner,
  createXingchiFallbackScanner,
} from "@/server/quota/funtokenSessionSync";
import {
  readDashboardAccessToken,
  todayKey,
  withConnectionCheckinLock,
} from "@/server/quota/providerCheckin";

const SUPPORTED_CHECKIN_PROVIDERS = new Set(["xingchiapi", "openminds", "funtoken-api"]);

/**
 * Trigger one daily check-in now instead of waiting for the scheduler tick
 *
 * Uses the dashboard session in providerSpecificData and writes the outcome back
 * under the per-connection lock so concurrent edits or token rotations are preserved
 *
 * @param request incoming request (no body expected)
 * @param params route params carrying connectionId
 * @return the check-in outcome
 */
export async function POST(request, { params }: any) {
  try {
    const { connectionId } = await params;
    return await withConnectionCheckinLock(connectionId, async () => {
      const connection = await getProviderConnectionById(connectionId);
      if (!connection) return Response.json({ error: "Connection not found" }, { status: 404 });
      if (!SUPPORTED_CHECKIN_PROVIDERS.has(connection.provider)) {
        return Response.json(
          { error: "Check-in is not supported for this provider." },
          { status: 400 },
        );
      }

      const psd = (connection.providerSpecificData || {}) as Record<string, unknown>;
      const usedToken = readDashboardAccessToken(psd);
      const proxyOptions = await resolveConnectionProxyConfig(psd).catch(() => null);
      const result = (
        connection.provider === "funtoken-api"
          ? await checkinFuntoken(psd, proxyOptions as any, {
              fallbackScanSession: createFuntokenFallbackScanner(
                typeof psd.funtokenUserId === "string" ? psd.funtokenUserId : null,
              ),
            })
          : connection.provider === "openminds"
            ? await checkinOpenMinds(psd, proxyOptions as any, {
                fallbackScanSession: createOpenMindsFallbackScanner(
                  typeof psd.openmindsUserId === "string" ? psd.openmindsUserId : null,
                ),
              })
            : await checkinXingchiapi(psd, proxyOptions as any, {
                fallbackScanSession: createXingchiFallbackScanner(
                  typeof psd.xingchiUserId === "string" ? psd.xingchiUserId : null,
                ),
              })
      ) as {
        ok: boolean;
        message: string;
        authError?: boolean;
        alreadyCheckedIn?: boolean;
        checkinDisabled?: boolean;
        balanceFull?: boolean;
        updatedCredentials?: FuntokenUpdatedCredentials;
      };

      const updatedCreds = result.updatedCredentials;
      const shouldWriteCheckinState =
        !result.checkinDisabled && !result.balanceFull && (result.ok || result.authError);

      if (shouldWriteCheckinState || updatedCreds?.accessToken) {
        const latest = (await getProviderConnectionById(connectionId)) || connection;
        const freshPsd = (latest.providerSpecificData || {}) as Record<string, unknown>;
        const currentToken = readDashboardAccessToken(freshPsd);

        // Preserve a newly linked token if one arrived while the check-in request was in flight
        if (!currentToken || currentToken === usedToken || result.ok) {
          const nextPsd: Record<string, unknown> = { ...freshPsd };
          if (updatedCreds?.accessToken) {
            nextPsd.accessToken = updatedCreds.accessToken;
            if (updatedCreds.refreshToken !== undefined && updatedCreds.refreshToken !== null) {
              nextPsd.refreshToken = updatedCreds.refreshToken;
            }
            if (updatedCreds.funtokenDeviceId) {
              nextPsd.funtokenDeviceId = updatedCreds.funtokenDeviceId;
            }
          }
          if (shouldWriteCheckinState) {
            nextPsd.lastCheckinDate = todayKey();
            nextPsd.lastCheckinAt = new Date().toISOString();
            nextPsd.lastCheckinMessage = result.message;
            nextPsd.lastCheckinOk = result.ok;
          }
          await updateProviderConnection(connectionId, { providerSpecificData: nextPsd });
        }
      }

      const publicResult = { ...result };
      delete publicResult.updatedCredentials;
      if (result.ok) return Response.json(publicResult);
      const status = result.authError ? 401 : 409;
      return Response.json(publicResult, { status });
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(`[Checkin] ${message}`);
    return Response.json({ error: message }, { status: 500 });
  }
}
