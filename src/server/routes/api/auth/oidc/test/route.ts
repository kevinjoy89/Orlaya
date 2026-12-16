import { jsonResponse } from "@/server/response";
import { requestCookies } from "@/server/context";
import { getSettings } from "@/lib/localDb";
import { fetchOidcDiscovery, getPublicOrigin, probeOidcClientSecret } from "@/lib/auth/oidc";
import { verifyDashboardAuthToken } from "@/lib/auth/dashboardSession";
import { isNodeUrlAllowed } from "@/server/nodeUrlGuard.js";

async function canAccessTestRoute() {
  const settings = await getSettings();
  if (settings.requireLogin === false) return true;

  const cookieStore = await requestCookies();
  const token = cookieStore.get("auth_token")?.value;
  return await verifyDashboardAuthToken(token);
}

// Issuer identifiers that differ only in trailing slashes name the same issuer
function withoutTrailingSlashes(value) {
  return String(value || "").trim().replace(/\/+$/, "");
}

export async function POST(request) {
  try {
    if (!(await canAccessTestRoute())) {
      return jsonResponse({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));
    const settings = await getSettings();

    const issuerUrl = String(body.issuerUrl || settings.oidcIssuerUrl || "").trim();
    const clientId = String(body.clientId || settings.oidcClientId || "").trim();
    const scopes = String(body.scopes || settings.oidcScopes || "openid profile email").trim() || "openid profile email";
    // The settings API never returns the stored secret, so it is only good for
    // the issuer it was saved with: tied to an issuer the caller names instead,
    // it would be sent to any host the caller picks
    const storedSecretApplies =
      withoutTrailingSlashes(issuerUrl) === withoutTrailingSlashes(settings.oidcIssuerUrl);
    const clientSecret = String(
      Object.prototype.hasOwnProperty.call(body, "clientSecret")
        ? body.clientSecret
        : storedSecretApplies
          ? settings.oidcClientSecret || ""
          : ""
    ).trim();

    if (!issuerUrl) {
      return jsonResponse({ error: "Issuer URL is required" }, { status: 400 });
    }
    if (!clientId) {
      return jsonResponse({ error: "Client ID is required" }, { status: 400 });
    }

    // issuerUrl comes from the request body; the discovery document and its
    // token_endpoint are then fetched server-side, so both hops must be public
    if (!await isNodeUrlAllowed(request, issuerUrl)) {
      return jsonResponse({ error: "Issuer URL not allowed" }, { status: 400 });
    }

    const discovery = await fetchOidcDiscovery(issuerUrl);
    const redirectUri = `${getPublicOrigin(request)}/api/auth/oidc/callback`;
    if (!await isNodeUrlAllowed(request, discovery.token_endpoint)) {
      return jsonResponse({ error: "Token endpoint not allowed" }, { status: 400 });
    }
    const secretProbe = await probeOidcClientSecret({
      tokenEndpoint: discovery.token_endpoint,
      clientId,
      clientSecret,
      redirectUri,
    });

    if (secretProbe.tested && secretProbe.valid === false) {
      return jsonResponse({
        ok: false,
        discoveryOk: true,
        clientSecretTested: true,
        clientSecretValid: false,
        issuerUrl,
        clientId,
        scopes,
        redirectUri,
        authorizationEndpoint: discovery.authorization_endpoint || "",
        tokenEndpoint: discovery.token_endpoint || "",
        jwksUri: discovery.jwks_uri || "",
        error: `Discovery loaded, but the client secret is not valid: ${secretProbe.message}`,
      });
    }

    return jsonResponse({
      ok: true,
      discoveryOk: true,
      clientSecretTested: secretProbe.tested,
      clientSecretValid: secretProbe.valid,
      issuerUrl,
      clientId,
      scopes,
      redirectUri,
      authorizationEndpoint: discovery.authorization_endpoint || "",
      tokenEndpoint: discovery.token_endpoint || "",
      jwksUri: discovery.jwks_uri || "",
      message: secretProbe.message,
    });
  } catch (error) {
    return jsonResponse({ error: error.message || "OIDC test failed" }, { status: 500 });
  }
}
