import { SAML, ValidateInResponseTo } from "@node-saml/node-saml";
import { getSettings } from "../db/repos/settingsRepo.js";
import { resolvePublicOrigin } from "./publicOrigin.js";

/**
 * Formats a raw Base64 string or unformatted X.509 certificate into standard PEM format.
 * @param {string} certStr
 * @returns {string}
 */
export function formatX509Certificate(certStr) {
  if (!certStr || typeof certStr !== "string") return "";
  const clean = certStr
    .replace(/-----BEGIN CERTIFICATE-----/gi, "")
    .replace(/-----END CERTIFICATE-----/gi, "")
    .replace(/[^A-Za-z0-9+/=]/g, "");

  if (!clean) return "";

  const lines = clean.match(/.{1,64}/g) || [];
  return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----`;
}

/**
 * Checks whether SAML configuration has essential parameters (entryPoint & cert).
 * @param {object} settings
 * @returns {boolean}
 */
export function isSamlConfigured(settings) {
  return Boolean(settings?.samlEntryPoint && settings?.samlCert);
}

/**
 * Fetches settings and returns runtime status + settings.
 * @returns {Promise<{ configured: boolean, settings: object }>}
 */
export async function getSamlRuntimeConfig() {
  const settings = await getSettings();
  return {
    configured: isSamlConfigured(settings),
    settings,
  };
}

/**
 * Creates a configured `@node-saml/node-saml` SAML instance with security defaults.
 * @param {object} settings
 * @param {string} origin
 * @returns {SAML}
 */
const DUMMY_FALLBACK_CERT =
  "-----BEGIN CERTIFICATE-----\nMIIC...DUMMY...\n-----END CERTIFICATE-----";

function trimTrailingSlashes(str) {
  return (str || "").replace(/\/+$/, "");
}

/**
 * Resolves the public Base URL / Origin for SAML requests.
 * Respects settings.baseUrl, process.env.BASE_URL and — only when the
 * deployment opts in — the x-forwarded-proto / x-forwarded-host headers.
 * @param {Request} request
 * @param {object} settings
 * @returns {string}
 */
export function getSamlBaseUrl(request, settings) {
  const configuredBaseUrl =
    (settings?.baseUrl || "").trim() ||
    process.env.BASE_URL ||
    "";

  if (configuredBaseUrl) {
    return trimTrailingSlashes(configuredBaseUrl);
  }

  if (request) {
    return resolvePublicOrigin(request, "");
  }

  return "http://localhost:20128";
}

export function createSamlInstance(settings, origin) {
  const cert = formatX509Certificate(settings?.samlCert || "") || DUMMY_FALLBACK_CERT;
  const callbackUrl = `${origin}/api/auth/saml/acs`;
  return new SAML({
    entryPoint: settings?.samlEntryPoint || "https://example.com/sso",
    issuer: settings?.samlIssuer || "urn:orlaya:sp",
    idpCert: cert,
    callbackUrl: callbackUrl,
    acceptedClockSkewMs: 60000,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: true,
    validateInResponseTo: ValidateInResponseTo.never,
    requestIdExpirationPeriodMs: 28800000, // 8 hours
  });
}

/**
 * Builds SAML AuthnRequest redirect URL and returns { authorizeUrl, requestId }.
 * @param {Request} request
 * @param {object} settings
 * @returns {Promise<{ authorizeUrl: string, requestId: string }>}
 */
export async function buildSamlAuthorizeUrl(request, settings) {
  const origin = getSamlBaseUrl(request, settings);
  const samlInstance = createSamlInstance(settings, origin);

  const xml = await (samlInstance as any).generateAuthorizeRequestAsync(false, false);
  const match = xml.match(/ID="([^"]+)"/);
  const requestId = match ? match[1] : "";

  const authorizeUrl = await samlInstance._requestToUrlAsync(xml, null, "authorize", {});

  return { authorizeUrl, requestId };
}

/**
 * Extracts the case-sensitive InResponseTo attribute from the root element's
 * opening tag, skipping leading XML declarations, comments, and DOCTYPE blocks
 * @param {string} xml
 * @returns {string | null}
 */
function extractRootInResponseTo(xml: string): string | null {
  let rest = xml;
  const leadingToken = /^(?:\s+|<\?[\s\S]*?\?>|<!--[\s\S]*?-->|<!DOCTYPE\s+(?:[^>\[]|\[[\s\S]*?\])*?>)/i;
  while (true) {
    const match = rest.match(leadingToken);
    if (!match) break;
    rest = rest.slice(match[0].length);
  }
  const rootOpen = rest.match(/^<[^\s/>]+((?:"[^"]*"|'[^']*'|[^>"'])*)>/);
  if (!rootOpen) return null;
  const attrMatch = rootOpen[1].match(/(?:^|\s)InResponseTo\s*=\s*(?:"([^"]*)"|'([^']*)')/);
  if (!attrMatch) return null;
  return attrMatch[1] ?? attrMatch[2] ?? null;
}

/**
 * Validates SAML POST response from IdP ACS callback and returns user profile.
 * @param {Request} request
 * @param {object} body - Parsed form body or object containing SAMLResponse
 * @param {string} expectedRequestId - Request ID stored in saml_state cookie
 * @param {object} settings
 * @returns {Promise<object>}
 */
export async function validateSamlResponse(request, body, expectedRequestId, settings) {
  if (!settings?.samlCert) {
    throw new Error("IdP X.509 Certificate (samlCert) is missing or not configured");
  }

  const origin = getSamlBaseUrl(request, settings);
  const samlInstance = createSamlInstance(settings, origin);

  const container = typeof body === "object" && body !== null ? body : { SAMLResponse: body };
  const rawSamlResponse = container.SAMLResponse;

  if (!rawSamlResponse) {
    throw new Error("Missing SAMLResponse parameter in assertion POST body");
  }

  // The request id is the only thing binding an assertion to the login
  // attempt this browser started. Without it the InResponseTo comparison is
  // skipped, which turns the ACS endpoint into an assertion replay and a login
  // CSRF target, so a missing state cookie fails closed.
  if (!expectedRequestId) {
    throw new Error("Missing SAML request state: assertion replay protection is unavailable");
  }

  // A quick reject on the root tag attributes spares signature verification
  // for responses that clearly belong to another request, while ignoring XML
  // declarations or comments ahead of the root element
  const xml = Buffer.from(rawSamlResponse, "base64").toString("utf8");
  const stated = extractRootInResponseTo(xml);

  if (!stated || stated !== expectedRequestId) {
    throw new Error(`InResponseTo mismatch: expected ${expectedRequestId}, received ${stated || "none"}`);
  }

  const result = await samlInstance.validatePostResponseAsync({ SAMLResponse: rawSamlResponse });
  // The library answers with the bare profile or with the same profile wrapped
  // next to a logout flag; the binding is a field of the profile either way
  const profile = (result?.profile || result) as {
    inResponseTo?: string | null;
    getAssertion?: () => any;
  };

  const inResponseTo = profile?.inResponseTo || null;
  if (!inResponseTo || inResponseTo !== expectedRequestId) {
    throw new Error(`InResponseTo mismatch: expected ${expectedRequestId}, received ${inResponseTo || "none"}`);
  }

  // Also verify any InResponseTo inside the signed assertion's SubjectConfirmationData
  if (typeof profile?.getAssertion === "function") {
    const assertionDoc = profile.getAssertion();
    const confirmations = assertionDoc?.Assertion?.Subject?.[0]?.SubjectConfirmation;
    if (Array.isArray(confirmations)) {
      for (const sc of confirmations) {
        const subjectInResponseTo = sc?.SubjectConfirmationData?.[0]?.$?.InResponseTo;
        if (subjectInResponseTo && subjectInResponseTo !== expectedRequestId) {
          throw new Error(
            `InResponseTo mismatch: expected ${expectedRequestId}, received ${subjectInResponseTo}`
          );
        }
      }
    }
  }

  return profile;
}

/**
 * Generates standard SP XML Metadata.
 * @param {string} origin
 * @param {object} settings
 * @returns {string}
 */
export function generateSamlMetadata(origin, settings) {
  const samlInstance = createSamlInstance(settings, origin);
  return samlInstance.generateServiceProviderMetadata(null);
}

/**
 * Extracts email claim from SAML profile assertion.
 * @param {object} profile
 * @param {object} settings
 * @returns {string}
 */
export function pickSamlEmail(profile = {}, settings = {}) {
  if (!profile) return "";

  // 1. Configured custom attribute
  const customAttr = (settings as any).samlAttributeEmail;
  if (customAttr && profile[customAttr]) {
    const val = profile[customAttr];
    return Array.isArray(val) ? val[0] : String(val);
  }

  // 2. Common email claims
  const emailKeys = [
    "email",
    "emailAddress",
    "mail",
    "nameID",
    "nameId",
    "upn",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/nameidentifier",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/upn",
  ];

  for (const key of emailKeys) {
    if (profile[key]) {
      const val = profile[key];
      return Array.isArray(val) ? val[0] : String(val);
    }
  }

  // 3. Fallback: check attributes object if present
  if ((profile as any).attributes) {
    for (const key of emailKeys) {
      if ((profile as any).attributes[key]) {
        const val = (profile as any).attributes[key];
        return Array.isArray(val) ? val[0] : String(val);
      }
    }
  }

  return "";
}

/**
 * Extracts display name claim from SAML profile assertion.
 * @param {object} profile
 * @param {object} settings
 * @returns {string}
 */
export function pickSamlDisplayName(profile = {}, settings = {}) {
  if (!profile) return "";

  // 1. Configured custom attribute
  const customAttr = (settings as any).samlAttributeName;
  if (customAttr && profile[customAttr]) {
    const val = profile[customAttr];
    return Array.isArray(val) ? val[0] : String(val);
  }

  // 2. Common name claims
  const nameKeys = [
    "displayName",
    "name",
    "cn",
    "commonName",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name",
    "http://schemas.xmlsoap.org/ws/2005/05/identity/claims/givenname",
  ];

  for (const key of nameKeys) {
    if (profile[key]) {
      const val = profile[key];
      return Array.isArray(val) ? val[0] : String(val);
    }
  }

  // 3. Combined givenName + surname
  if ((profile as any).givenName || (profile as any).sn || (profile as any).surname) {
    const given = (profile as any).givenName || "";
    const surname = (profile as any).sn || (profile as any).surname || "";
    const combined = `${given} ${surname}`.trim();
    if (combined) return combined;
  }

  // 4. Fallback to email
  return pickSamlEmail(profile, settings);
}
