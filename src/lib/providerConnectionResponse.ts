import { AI_PROVIDERS } from "@/shared/constants/providers";

export function usesAwsCredentialForm(provider) {
  return AI_PROVIDERS[provider]?.credentialForm === "aws";
}

// Credentials that providers park inside providerSpecificData instead of the
// top-level apiKey/accessToken/refreshToken/idToken columns. The response
// serializer used to strip only the top-level four, so every nested credential
// below travelled to the browser with the connection list.
//
// Matching is exact-name plus a shape rule, and the shape rule skips the
// "…ExpiresAt" bookkeeping fields: a timestamp is not a secret, and the panel
// renders it.
const SECRET_PSD_FIELDS = new Set([
  "accessToken",
  "refreshToken",
  "idToken",
  "apiKey",
  "clientSecret",
  "copilotToken",
  "mimoPassToken",
  "oauthAccessToken",
  "sessionToken",
  "zcodeJwtToken",
  "zaiBusinessToken",
  "zaiRefreshToken",
]);

const SECRET_FIELD_SHAPE = /(?:token|secret|password|passwd|apikey|api_key|privatekey|credential)/i;

function isSecretPsdField(key: string): boolean {
  if (SECRET_PSD_FIELDS.has(key)) return true;
  if (/expiresat$/i.test(key)) return false;
  return SECRET_FIELD_SHAPE.test(key);
}

function sanitizeProviderSpecificData(providerSpecificData) {
  if (!providerSpecificData || typeof providerSpecificData !== "object") return undefined;
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(providerSpecificData)) {
    if (isSecretPsdField(key)) continue;
    safe[key] = value;
  }
  return safe;
}

export function toProviderConnectionResponse(connection) {
  const { apiKey, accessToken, refreshToken, idToken, ...safe } = connection;

  if (!connection.providerSpecificData) {
    return safe;
  }

  const providerSpecificData = sanitizeProviderSpecificData(connection.providerSpecificData);
  return { ...safe, providerSpecificData: providerSpecificData || {} };
}
