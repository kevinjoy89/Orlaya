// App-side persistence and local-browser fallback recovery helpers for
// rotating browser-linked dashboard sessions (FunTokenAPI and XingchiAPI)

import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { findBrowserSessions, type BrowserLinkProviderId } from "@/lib/providerLinkStorage";
import type {
  FuntokenFallbackScanner,
  FuntokenUpdatedCredentials,
} from "engine/services/usage/funtoken-api.js";
import type {
  XingchiapiFallbackScanner,
  XingchiapiUpdatedCredentials,
} from "engine/services/usage/xingchiapi.js";
import type {
  OpenMindsFallbackScanner,
  OpenMindsUpdatedCredentials,
} from "engine/services/usage/openminds.js";
import { withConnectionCheckinLock } from "./providerCheckin";

function createBrowserSessionFallbackScanner(
  provider: Extract<BrowserLinkProviderId, "funtoken-api" | "xingchiapi" | "openminds">,
  connectionUserId?: string | null,
) {
  return (expectedUserId?: string | null) => {
    const targetUserId = (expectedUserId || connectionUserId || "").trim();
    const scan = findBrowserSessions(provider);
    if (!scan.tokens.length) return null;

    const matched = targetUserId
      ? scan.tokens.find((item) => item.claims?.userId === targetUserId)
      : scan.tokens[0];
    if (!matched) return null;

    return {
      accessToken: matched.token,
      refreshToken: matched.refreshToken || null,
      deviceId: matched.deviceId || matched.claims?.deviceId || null,
      userId: matched.claims?.userId || null,
    };
  };
}

/**
 * Build a fallback scanner that re-reads Chromium storage only for the same
 * FunTokenAPI user id when the stored refresh_token has already been rotated
 *
 * @param connectionUserId optional stored funtokenUserId for strict identity match
 * @return callback compatible with engine/services/usage/funtoken-api
 */
export function createFuntokenFallbackScanner(
  connectionUserId?: string | null,
): FuntokenFallbackScanner {
  return createBrowserSessionFallbackScanner("funtoken-api", connectionUserId);
}

/**
 * Build a fallback scanner that re-reads local browser storage only for the same
 * XingchiAPI user id when the stored refresh_token was rotated in a browser tab
 *
 * @param connectionUserId optional stored xingchiUserId for strict identity match
 * @return callback compatible with engine/services/usage/xingchiapi
 */
export function createXingchiFallbackScanner(
  connectionUserId?: string | null,
): XingchiapiFallbackScanner {
  const scanner = createBrowserSessionFallbackScanner("xingchiapi", connectionUserId);
  return (expectedUserId?: string | null) => {
    const found = scanner(expectedUserId);
    if (!found) return null;
    return {
      accessToken: found.accessToken,
      refreshToken: found.refreshToken || null,
      userId: found.userId || null,
    };
  };
}

/**
 * Build a fallback scanner that re-reads local browser storage only for the same
 * OpenMinds user id when the stored refresh_token was rotated in a browser tab
 *
 * @param connectionUserId optional stored openmindsUserId for strict identity match
 * @return callback compatible with engine/services/usage/openminds
 */
export function createOpenMindsFallbackScanner(
  connectionUserId?: string | null,
): OpenMindsFallbackScanner {
  const scanner = createBrowserSessionFallbackScanner("openminds", connectionUserId);
  return (expectedUserId?: string | null) => {
    const found = scanner(expectedUserId);
    if (!found) return null;
    return {
      accessToken: found.accessToken,
      refreshToken: found.refreshToken || null,
      userId: found.userId || null,
    };
  };
}

/**
 * Persist refreshed or recovered browser-session credentials under the
 * per-connection lock without clobbering concurrent metadata updates
 *
 * @param connectionId target provider connection id
 * @param updated refreshed credential fields from engine usage/checkin calls
 */
export async function persistBrowserSessionCredentials(
  connectionId: string,
  updated:
    | FuntokenUpdatedCredentials
    | XingchiapiUpdatedCredentials
    | OpenMindsUpdatedCredentials
    | null
    | undefined,
): Promise<void> {
  if (!connectionId || !updated?.accessToken) return;

  await withConnectionCheckinLock(connectionId, async () => {
    const latest = await getProviderConnectionById(connectionId);
    if (!latest) return;

    const psd = (latest.providerSpecificData || {}) as Record<string, unknown>;
    const nextPsd: Record<string, unknown> = {
      ...psd,
      accessToken: updated.accessToken,
    };
    if (updated.refreshToken !== undefined && updated.refreshToken !== null) {
      nextPsd.refreshToken = updated.refreshToken;
    }
    if ("funtokenDeviceId" in updated && updated.funtokenDeviceId) {
      nextPsd.funtokenDeviceId = updated.funtokenDeviceId;
    }

    await updateProviderConnection(connectionId, {
      providerSpecificData: nextPsd,
    });
  });
}

export const persistFuntokenCredentials = persistBrowserSessionCredentials;
