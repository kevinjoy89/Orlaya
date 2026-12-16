// Dashboard-session link for providers whose quota lives behind a web session
// cookie rather than the inference API key
//
// Some sites keep browser cookies HttpOnly, so the localStorage scanner cannot
// see them. This route accepts a pasted session cookie (or scans local browser
// cookie stores when source === "browser"), verifies it against the account
// endpoint, and stores it alongside the normalized account identity metadata.

import { jsonResponse } from "@/server/response";
import {
  getProviderConnectionById,
  updateProviderConnection,
} from "@/lib/localDb";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { scanBrowserCookies } from "@/lib/browserCookies";
import {
  getU1s1Usage,
  normalizeU1s1Session,
  type U1s1Site,
  type U1s1Usage,
} from "engine/services/usage/u1s1.js";

const PROVIDER_SITES: Record<string, U1s1Site> = {
  u1s1: "global",
  "u1s1-cn": "cn",
};

// Host suffix used to scope the cookie lookup to one site
const PROVIDER_COOKIE_HOSTS: Record<string, string> = {
  u1s1: "u1s1.dev",
  "u1s1-cn": "u1s1app.com",
};

const SESSION_COOKIE = "u1s1_session";

interface LinkSessionBody {
  connectionId?: unknown;
  provider?: unknown;
  session?: unknown;
  source?: unknown;
}

function resolveUsername(
  raw: Record<string, unknown> | undefined,
  email: string | null,
): string | null {
  const explicit = typeof raw?.username === "string" ? raw.username.trim() : "";
  if (explicit) return explicit;
  if (email) {
    const local = email.split("@")[0]?.trim();
    if (local) return local;
  }
  return null;
}

/**
 * Store a verified dashboard session (pasted or scanned from a local browser)
 * on an existing connection
 *
 * @param request body { connectionId, provider, session?, source? }
 * @return linked connection id, or a failure reason
 */
export async function POST(request: Request) {
  let body: LinkSessionBody;
  try {
    body = await request.json();
  } catch {
    return jsonResponse({ status: "failed", message: "Invalid JSON body" }, { status: 400 });
  }

  const connectionId = typeof body.connectionId === "string" ? body.connectionId.trim() : "";
  const provider = typeof body.provider === "string" ? body.provider.trim() : "";
  const pastedSession = normalizeU1s1Session(body.session);

  if (!connectionId) {
    return jsonResponse({ status: "failed", message: "connectionId is required" }, { status: 400 });
  }
  if (!provider || !(provider in PROVIDER_SITES)) {
    return jsonResponse(
      { status: "failed", message: `Session linking is not supported for ${provider || "this provider"}` },
      { status: 400 },
    );
  }
  if (!pastedSession && body.source !== "browser") {
    return jsonResponse({ status: "failed", message: "A dashboard session cookie is required" }, { status: 400 });
  }

  const connection = await getProviderConnectionById(connectionId);
  if (!connection) {
    return jsonResponse({ status: "failed", message: "Connection not found" }, { status: 404 });
  }
  if (connection.provider !== provider) {
    return jsonResponse(
      { status: "failed", message: "Connection does not belong to this provider" },
      { status: 400 },
    );
  }

  const latestPsd = (connection.providerSpecificData || {}) as Record<string, unknown>;
  let proxyOptions = null;
  try {
    proxyOptions = await resolveConnectionProxyConfig(latestPsd);
  } catch {
    proxyOptions = null;
  }

  const site = PROVIDER_SITES[provider];
  let session = pastedSession;
  let resolvedFrom: "pasted" | "browser" = "pasted";
  let matchedBrowser: string | null = null;
  let matchedProfile: string | null = null;
  let verifiedUsage: U1s1Usage | null = null;

  if (!session && body.source === "browser") {
    const host = PROVIDER_COOKIE_HOSTS[provider];
    const scan = scanBrowserCookies(SESSION_COOKIE, host);
    if (scan.cookies.length === 0) {
      return jsonResponse(
        {
          status: "failed",
          message:
            scan.message ||
            "No dashboard session found in Chrome, Edge, Brave or Safari. Sign in to the site first, or paste the cookie instead.",
        },
        { status: 400 },
      );
    }

    // Probe discovered cookies in freshest-first order so a stale profile never shadows a live one
    let lastUsage: U1s1Usage | null = null;
    for (const hit of scan.cookies) {
      const candidateUsage = await getU1s1Usage({ accessToken: hit.value }, proxyOptions, site);
      if (candidateUsage.quotas) {
        session = hit.value;
        verifiedUsage = candidateUsage;
        resolvedFrom = "browser";
        matchedBrowser =
          typeof hit.browser === "string" && hit.browser.trim() && hit.browser.trim() !== "Browser"
            ? hit.browser.trim()
            : null;
        matchedProfile =
          typeof hit.profile === "string" && hit.profile.trim() ? hit.profile.trim() : null;
        break;
      }
      lastUsage = candidateUsage;
    }

    if (!session || !verifiedUsage) {
      return jsonResponse(
        {
          status: "failed",
          message: lastUsage?.message || "The dashboard session could not be verified",
        },
        { status: 400 },
      );
    }
  } else {
    // Verify before writing: a stale cookie must not replace a working one
    const usage = await getU1s1Usage({ accessToken: session }, proxyOptions, site);
    if (!usage.quotas) {
      return jsonResponse(
        { status: "failed", message: usage.message || "The dashboard session could not be verified" },
        { status: 400 },
      );
    }
    verifiedUsage = usage;
  }

  const raw = verifiedUsage.raw as Record<string, unknown> | undefined;
  const email =
    typeof raw?.email === "string" && raw.email.trim() ? raw.email.trim() : null;
  const userId =
    typeof raw?.userId === "string" && raw.userId.trim()
      ? raw.userId.trim()
      : email;
  const username = resolveUsername(raw, email);

  const nextPsd: Record<string, unknown> = {
    ...latestPsd,
    accessToken: session,
  };
  if (userId) nextPsd.u1s1UserId = userId;
  if (username) nextPsd.u1s1Username = username;
  if (resolvedFrom === "browser") {
    if (matchedBrowser) nextPsd.sourceBrowser = matchedBrowser;
    else delete nextPsd.sourceBrowser;
    if (matchedProfile) nextPsd.sourceProfile = matchedProfile;
    else delete nextPsd.sourceProfile;
  } else {
    delete nextPsd.sourceBrowser;
    delete nextPsd.sourceProfile;
  }

  await updateProviderConnection(connection.id, {
    providerSpecificData: nextPsd,
    ...(email && !connection.email ? { email } : {}),
  });

  return jsonResponse({
    status: "linked",
    connectionId: connection.id,
    email,
    source: resolvedFrom,
  });
}
