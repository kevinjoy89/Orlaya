import { PROVIDERS } from "../providers/index.js";

const XAI_ISSUER = "https://auth.x.ai";
const XAI_AUTH_ENDPOINT_PATH = "/oauth2/authorize";
const XAI_TOKEN_ENDPOINT_PATH = "/oauth2/token";
const XAI_DISCOVERY_PATH = "/.well-known/openid-configuration";

export const XAI_OAUTH_CONFIG = {
  clientId: PROVIDERS["xai"]?.clientId,
  issuer: XAI_ISSUER,
  authEndpointPath: XAI_AUTH_ENDPOINT_PATH,
  tokenEndpointPath: XAI_TOKEN_ENDPOINT_PATH,
  discoveryPath: XAI_DISCOVERY_PATH,
  authorizeUrl: `${XAI_ISSUER}${XAI_AUTH_ENDPOINT_PATH}`,
  tokenUrl: `${XAI_ISSUER}${XAI_TOKEN_ENDPOINT_PATH}`,
  discoveryUrl: `${XAI_ISSUER}${XAI_DISCOVERY_PATH}`,
};

interface XaiEndpoints {
  authorizeUrl: string;
  tokenUrl: string;
}

let cachedDiscovery: XaiEndpoints | null = null;

export function validateXaiOAuthEndpoint(rawUrl: unknown, field: string) {
  const value = String(rawUrl || "").trim();
  if (!value) throw new Error(`xai discovery ${field} is empty`);

  let parsed;
  try {
    parsed = new URL(value);
  } catch (err) {
    throw new Error(`xai discovery ${field} is invalid: ${err.message}`);
  }

  if (parsed.protocol !== "https:") {
    throw new Error(`xai discovery ${field} must use https: ${value}`);
  }

  const host = parsed.hostname.toLowerCase().trim();
  if (host !== "x.ai" && !host.endsWith(".x.ai")) {
    throw new Error(`xai discovery ${field} host ${host} is not on x.ai`);
  }

  return value;
}

export async function discoverXaiEndpoints(): Promise<XaiEndpoints> {
  if (cachedDiscovery) return cachedDiscovery;

  try {
    const res = await fetch(XAI_OAUTH_CONFIG.discoveryUrl, {
      headers: { Accept: "application/json" },
    });
    if (res.ok) {
      const data = await res.json();
      cachedDiscovery = {
        authorizeUrl: validateXaiOAuthEndpoint(data.authorization_endpoint, "authorization_endpoint"),
        tokenUrl: validateXaiOAuthEndpoint(data.token_endpoint, "token_endpoint"),
      };
      return cachedDiscovery;
    }
  } catch {
    // Use the configured endpoints if discovery is unavailable or invalid
  }

  cachedDiscovery = {
    authorizeUrl: XAI_OAUTH_CONFIG.authorizeUrl,
    tokenUrl: XAI_OAUTH_CONFIG.tokenUrl,
  };
  return cachedDiscovery;
}

export async function requestXaiTokenRefresh(refreshToken: string) {
  const { tokenUrl } = await discoverXaiEndpoints();
  const res = await fetch(tokenUrl, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
    },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: XAI_OAUTH_CONFIG.clientId,
      refresh_token: refreshToken,
    }),
  });
  if (!res.ok) {
    const err = await res.text();
    throw new Error(`xAI token refresh failed: ${err}`);
  }
  return await res.json();
}
