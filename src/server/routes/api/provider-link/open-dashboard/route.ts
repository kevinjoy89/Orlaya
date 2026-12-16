// Opens the provider's official web dashboard in the exact browser (and Chromium
// profile) from which a session connection was imported so users can complete
// human check-in flows in the right signed-in browser context

import { getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { openInTargetBrowser } from "@/lib/openInBrowser";
import { findBrowserSessions, type BrowserLinkProviderId } from "@/lib/providerLinkStorage";
import { jsonResponse } from "@/server/response";

// Derive destination strictly from provider id — never accept client-supplied URLs
const DASHBOARD_URLS: Record<string, string> = {
  u1s1: "https://u1s1.dev/dashboard",
  "u1s1-cn": "https://u1s1app.com/dashboard",
};

function cleanMeta(value: unknown, disallowValue?: string): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed === disallowValue) return null;
  return trimmed;
}

function inferBrowserSourceFromCookies(
  provider: BrowserLinkProviderId,
  psd: Record<string, unknown>,
): { browser: string | null; profile: string | null } {
  const token = typeof psd.accessToken === "string" ? psd.accessToken.trim() : "";
  const userId = typeof psd.u1s1UserId === "string" ? psd.u1s1UserId.trim() : "";
  if (!token && !userId) return { browser: null, profile: null };

  const scan = findBrowserSessions(provider);
  if (!scan?.tokens?.length) return { browser: null, profile: null };

  const tokenHit = token ? scan.tokens.find((c) => c.token === token) : undefined;
  const userMatches =
    !tokenHit && userId
      ? scan.tokens.filter((c) => c.claims?.userId && String(c.claims.userId) === userId)
      : [];
  const chosen = tokenHit || (userMatches.length === 1 ? userMatches[0] : undefined);
  if (!chosen) return { browser: null, profile: null };

  return {
    browser: cleanMeta(chosen.browser, "Browser"),
    profile: cleanMeta(chosen.profile),
  };
}

/**
 * Open a dashboard URL in the connection's recorded source browser
 *
 * @param request JSON payload containing { connectionId }
 * @return launch outcome describing resolved browser/profile and fallback status
 */
export async function POST(request: Request) {
  let body: Record<string, unknown> = {};
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, { status: 400 });
  }

  const connectionId = typeof body?.connectionId === "string" ? body.connectionId.trim() : "";
  if (!connectionId) {
    return jsonResponse({ error: "connectionId is required" }, { status: 400 });
  }

  const connection = await getProviderConnectionById(connectionId);
  if (!connection) {
    return jsonResponse({ error: "Connection not found" }, { status: 404 });
  }

  const targetUrl = DASHBOARD_URLS[connection.provider];
  if (!targetUrl) {
    return jsonResponse(
      { error: `Connection provider ${connection.provider} has no external dashboard check-in` },
      { status: 400 },
    );
  }

  const psd = ((connection.providerSpecificData || {}) as Record<string, unknown>);
  let sourceBrowser = cleanMeta(psd.sourceBrowser, "Browser");
  let sourceProfile = cleanMeta(psd.sourceProfile);

  // Backfill older connections imported before browser source metadata was stored
  if (!sourceBrowser) {
    const inferred = inferBrowserSourceFromCookies(connection.provider as BrowserLinkProviderId, psd);
    if (inferred.browser) {
      sourceBrowser = inferred.browser;
      sourceProfile = inferred.profile;
      const nextPsd: Record<string, unknown> = {
        ...psd,
        sourceBrowser,
        ...(sourceProfile ? { sourceProfile } : {}),
      };
      await updateProviderConnection(connection.id, { providerSpecificData: nextPsd }).catch(
        (err) => {
          console.warn(
            `[open-dashboard] failed to backfill sourceBrowser for ${connection.id}:`,
            err?.message || err,
          );
        },
      );
    }
  }

  try {
    const launched = await openInTargetBrowser({
      url: targetUrl,
      browser: sourceBrowser,
      profile: sourceProfile,
    });
    return jsonResponse({
      ok: true,
      url: targetUrl,
      browser: launched.browser,
      profile: launched.profile,
      fallbackUsed: launched.fallbackUsed,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return jsonResponse({ error: `Failed to open browser: ${message}` }, { status: 500 });
  }
}
