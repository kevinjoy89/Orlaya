// Framework-agnostic guard ported from the legacy proxy.
//
// Behavior contract is unchanged: same path lists, same evaluation order
// (local-only gate -> always-protected -> public LLM API -> deny-by-default
// /api -> /dashboard redirect -> / redirect), same status codes and bodies.
// The only change is that a continue signal becomes a null return (continue)
// and JSON/redirect responses are plain fetch Responses. The pre-rewrite
// pathname is what the guard evaluates — callers must dispatch before applying
// rewriteToAppPath, exactly as the legacy proxy ran before rewrites.
import { getSettings, validateApiKey } from "@/lib/localDb";
import { getConsistentMachineId } from "@/shared/utils/machineId";
import { verifyDashboardAuthToken } from "@/lib/auth/dashboardSession";
import {
  applyTrustedProxySetting,
  hasShellIdentity,
  isLoopbackHostname,
  isLoopbackPeer,
  isRemoteOnlyDeployment,
} from "@/lib/auth/localTrust";

const CLI_TOKEN_HEADER = "x-orlaya-cli-token";
const CLI_TOKEN_SALT = "orlaya-cli-auth";

// JSON responses emit `application/json;charset=utf-8`; keep the exact
// bytes so unauthenticated responses are wire-identical to the baseline.
const JSON_CONTENT_TYPE = "application/json;charset=utf-8";

let cachedCliToken = null;
async function getCliToken() {
  if (!cachedCliToken) cachedCliToken = await getConsistentMachineId(CLI_TOKEN_SALT);
  return cachedCliToken;
}

// Reused by shell-only endpoints (e.g. /api/agent-usage/ingest): panel requests
// carry no CLI token header and browser-originated ones are rejected naturally.
export async function hasValidCliToken(request) {
  const headers = request.headers;
  // Beyond the literal upstream header name, accept X-CLI-Token as well: the
  // desktop shell's Rust HTTP client cannot send header names containing
  // braces/uppercase mixups; the two are equivalent and either one suffices.
  const token =
    headers.get(CLI_TOKEN_HEADER) ?? headers.get("X-CLI-Token");
  if (!token) return false;
  return token === await getCliToken();
}

// Public API paths — no auth required (LLM API has its own key auth inside handler).
const PUBLIC_API_PATHS = [
  "/api/health",
  "/api/init",
  "/api/auth/login",
  "/api/auth/logout",
  "/api/auth/status",
  "/api/auth/oidc/start",
  "/api/auth/oidc/callback",
  "/api/auth/saml/start",
  "/api/auth/saml/acs",
  "/api/auth/saml/metadata",
  // The sign-in hand-off: the caller is the desktop app, and it proves that
  // with the shell guard token in its User-Agent. The handler checks it, so
  // the path may not require a dashboard session — the main window has none
  // yet at that point.
  "/api/auth/sso/claim",
  "/api/settings/require-login",
];

// Public top-level prefixes (LLM API endpoints with their own API key auth).
// Keep root-level rewrites here too: the guard runs before the rewrites are
// applied, mirroring where the legacy proxy sat in front of the route rewrites.
const PUBLIC_PREFIXES = ["/v1", "/v1beta", "/api/v1", "/api/v1beta", "/codex", "/responses"];

// Always require JWT token regardless of requireLogin setting
const ALWAYS_PROTECTED = [
  "/api/shutdown",
  "/api/settings/database",
  "/api/version/shutdown",
  "/api/version/update",
  "/api/oauth/cursor/auto-import",
  "/api/oauth/kiro/auto-import",
  "/api/oauth/zed/auto-import",
  "/api/oauth/xiaomi-mimo/auto-import",
  "/api/provider-link/browser",
  "/api/provider-link/session",
  "/api/provider-link/open-dashboard",
];

// Host credential import routes triggered from the desktop UI may bypass the
// session cookie requirement when login is turned off, provided the request
// proves both loopback peer locality and the per-launch desktop shell token
const SHELL_PASSWORDLESS_ALLOWED_PATHS = [
  "/api/oauth/cursor/auto-import",
  "/api/oauth/kiro/auto-import",
  "/api/oauth/zed/auto-import",
  "/api/oauth/xiaomi-mimo/auto-import",
  "/api/provider-link/browser",
  "/api/provider-link/session",
  "/api/provider-link/open-dashboard",
];

// Every /api/* path that is not public requires a valid dashboard session (or
// CLI token) — the deny-by-default branch in dispatchGuard() covers them all.
// There is deliberately no "sensitive paths" list here: an enumeration that is
// not enforced is a trap for the next reader, who assumes the paths it names
// are the protected ones.

// Routes that spawn child processes or read host secrets — restrict to localhost.
const LOCAL_ONLY_PATHS = [
  "/api/mcp/",
  "/api/oauth/cursor/auto-import",
  "/api/oauth/kiro/auto-import",
  "/api/oauth/zed/auto-import",
  // Reads the Xiaomi credential file from the user's home directory
  "/api/oauth/xiaomi-mimo/auto-import",
  // Scans local Chromium browser storage for a provider dashboard JWT
  "/api/provider-link/browser",
  // Reads or writes a dashboard session cookie on a provider connection
  "/api/provider-link/session",
  // Launches the matching local browser profile to open the provider check-in dashboard
  "/api/provider-link/open-dashboard",
  // Runs `npm install` for the pxpipe proxy
  "/api/pxpipe/install",
  "/api/auth/reset-password",
  "/api/headroom/start",
  "/api/headroom/stop",
  "/api/headroom/proxy",
];

export function isLocalRequest(request) {
  // Stamped by the connection acceptor when forwarding headers exist: the
  // request came through a reverse proxy, so the loopback socket is the proxy
  // hop, not the end-user.
  if (request.headers.get("x-9r-via-proxy")) return false;
  // A deployment published through a trusted reverse proxy has remote end
  // users: only the desktop app itself counts as local.
  if (isRemoteOnlyDeployment(request)) return false;
  if (!isLoopbackPeer(request)) return false;
  const origin = request.headers.get("origin");
  if (origin) {
    try {
      if (!isLoopbackHostname(new URL(origin).hostname)) return false;
    } catch { return false; }
  }
  return true;
}

/**
 * Same-origin check for state-changing dashboard calls.
 *
 * Cookie presence proves nothing about who initiated a request: a cross-site
 * form POST carries the victim's cookies, and the response can still delete
 * them (a forced logout needs no session at all). The Origin header is the
 * signal — browsers always send it on POST, and a cross-site initiator cannot
 * make it match this server's origin. Requests without an Origin header are
 * not browser form posts (CLI, curl), so they carry no ambient-cookie risk.
 */
export function isSameOriginRequest(request) {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  if (origin === "null") return false;
  let originHost;
  try {
    originHost = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  // Loopback origins are all "this machine": the desktop webview, a panel
  // opened from another local port, or the CLI's local proxy.
  if (isLoopbackHostname(originHost)) return true;
  try {
    return new URL(request.url).origin === origin;
  } catch {
    return false;
  }
}

const UNSAFE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

/**
 * Determine whether an incoming unsafe request is a cross-origin or same-site
 * browser write that must be rejected to prevent cookie-based CSRF
 *
 * @param {Request} request Incoming HTTP request
 * @returns {boolean} True when the request is a forged write
 */
export function isForgedBrowserWrite(request) {
  if (!UNSAFE_METHODS.has(request.method.toUpperCase())) return false;
  const fetchSite = (request.headers.get("sec-fetch-site") || "").trim().toLowerCase();
  if (fetchSite) {
    if (fetchSite !== "same-origin" && fetchSite !== "none") return true;
    // Direct user navigations send Sec-Fetch-Site: none without Origin; if an
    // Origin header is present, fall back to verifying it is same-origin
    if (fetchSite === "none" && request.headers.get("origin")) {
      return !isSameOriginRequest(request);
    }
    return false;
  }
  return !isSameOriginRequest(request);
}

/**
 * Session cookies are SameSite=Lax, so they still ride along on same-site
 * requests: a page on another loopback port or on a sibling subdomain can send
 * state-changing calls as the user, with a text/plain body that request.json()
 * parses all the same. Browsers state the initiator's relation to the target
 * themselves in Sec-Fetch-Site; a request without it falls back to Origin
 *
 * @returns {Response|null} a 403 Response, or null when the write may proceed
 */
function forgedBrowserWrite(request) {
  return isForgedBrowserWrite(request)
    ? jsonError({ error: "Cross-origin request rejected" }, 403)
    : null;
}

function isPublicLlmApi(pathname) {
  return PUBLIC_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function readCookie(request, name) {
  const header = request.headers.get("cookie");
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return { name, value: part.slice(i + 1).trim() };
  }
  return undefined;
}

function extractApiKey(request) {
  const authHeader = request.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) return authHeader.slice(7);
  const apiKeyHeader = request.headers.get("x-api-key");
  if (apiKeyHeader) return apiKeyHeader;
  const googleApiKeyHeader = request.headers.get("x-goog-api-key");
  if (googleApiKeyHeader) return googleApiKeyHeader;
  return new URL(request.url).searchParams.get("key") || null;
}

async function hasValidApiKey(request) {
  const apiKey = extractApiKey(request);
  if (!apiKey) return false;
  return await validateApiKey(apiKey);
}

async function canAccessPublicLlmApi(request) {
  if (isLocalRequest(request)) return true;
  if (await hasValidCliToken(request)) return true;
  return await hasValidApiKey(request);
}

async function canAccessLocalOnlyRoute(request) {
  if (await hasValidCliToken(request)) return true;
  // Browser on host: loopback Host + Origin (blocks cross-origin CSRF) + auth (JWT or requireLogin=false)
  if (isLocalRequest(request) && await isAuthenticated(request)) return true;
  return false;
}

async function hasValidToken(request) {
  const token = readCookie(request, "auth_token")?.value;
  return await verifyDashboardAuthToken(token);
}

// Read settings directly from DB to avoid self-fetch deadlock in the guard
async function loadSettings() {
  try {
    const settings = await getSettings();
    // The trusted reverse proxy switch lives in the settings blob; keep the
    // in-process flag in sync so the sync trust helpers see the current value.
    applyTrustedProxySetting(settings);
    return settings;
  } catch {
    return null;
  }
}

async function isAuthenticated(request) {
  if (await hasValidToken(request)) return true;
  const settings = await loadSettings();
  if (settings && settings.requireLogin === false) return true;
  return false;
}

function isPublicApi(pathname) {
  if (isPublicLlmApi(pathname)) return true;
  return PUBLIC_API_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

function jsonError(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": JSON_CONTENT_TYPE },
  });
}

function redirect(location) {
  // Legacy redirects carry a RELATIVE Location and echo the destination
  // path as the body, with an explicit content-length — all three are part of
  // the observed contract. The body is bytes rather than a string so Node's
  // The relative redirect contract omits content-type on the wire.
  return new Response(new TextEncoder().encode(location), {
    status: 307,
    headers: {
      location,
      "content-length": String(new TextEncoder().encode(location).length),
    },
  });
}

// Shared with the mimo login branch — a forged 9r_mimo_login cookie must never
// turn the app into an unauthenticated forwarder.
export { isAuthenticated };

/**
 * Credentials require a dashboard session or the local passwordless shell
 * @param request Incoming credential request
 * @returns Whether this caller can read a dashboard secret
 */
export async function canReadDashboardSecret(request: Request) {
  if (isForgedBrowserWrite(request)) return false;
  if (await hasValidToken(request)) return true;
  return hasShellIdentity(request) && isLocalRequest(request) && (await loadSettings())?.requireLogin === false;
}

export const __test__ = {
  isLocalRequest,
  isPublicLlmApi,
  extractApiKey,
  canAccessPublicLlmApi,
  canAccessLocalOnlyRoute,
};

/**
 * Guard pipeline. Returns a Response to short-circuit (reject/redirect), or
 * null to let the caller continue to routing.
 */
export async function dispatchGuard(request) {
  const { pathname } = new URL(request.url);

  // Local-only gate for spawn-capable / host-secret routes.
  if (LOCAL_ONLY_PATHS.some((p) => pathname.startsWith(p))) {
    if (!(await canAccessLocalOnlyRoute(request))) {
      return jsonError({ error: "Local only: CLI token required" }, 403);
    }
  }

  // Always protected - require valid JWT or local CLI token (machineId-based)
  if (ALWAYS_PROTECTED.some((p) => pathname.startsWith(p))) {
    if (await hasValidCliToken(request)) return null;
    if (await hasValidToken(request)) return forgedBrowserWrite(request);
    if (
      SHELL_PASSWORDLESS_ALLOWED_PATHS.some((p) => pathname.startsWith(p)) &&
      hasShellIdentity(request) &&
      isLocalRequest(request)
    ) {
      const settings = await loadSettings();
      if (settings && settings.requireLogin === false) return null;
    }
    return jsonError({ error: "Unauthorized" }, 401);
  }

  if (isPublicLlmApi(pathname)) {
    if (await canAccessPublicLlmApi(request)) return null;
    return jsonError({ error: "API key required for remote API access" }, 401);
  }

  // Deny-by-default for /api/* — public allow-list bypasses, everything else requires auth.
  if (pathname.startsWith("/api/")) {
    if (isPublicApi(pathname)) return null;
    if (await hasValidCliToken(request)) return null;
    if (await hasValidToken(request)) return forgedBrowserWrite(request);
    if (await isAuthenticated(request)) return null;
    return jsonError({ error: "Unauthorized" }, 401);
  }

  // Protect all dashboard routes
  if (pathname.startsWith("/dashboard")) {
    let requireLogin = true;

    try {
      const settings = await loadSettings();
      if (settings) {
        requireLogin = settings.requireLogin !== false;
      }
    } catch {
      // On error, keep the default of requiring login
    }

    // If login not required, allow through
    if (!requireLogin) return null;

    // Verify JWT token
    const token = readCookie(request, "auth_token")?.value;
    if (token) {
      if (await verifyDashboardAuthToken(token)) {
        return null;
      }
      return redirect("/login");
    }

    return redirect("/login");
  }

  // Redirect / to /dashboard
  if (pathname === "/") {
    return redirect("/dashboard");
  }

  return null;
}

export const GUARD_PATH_LISTS = {
  PUBLIC_API_PATHS,
  PUBLIC_PREFIXES,
  ALWAYS_PROTECTED,
  LOCAL_ONLY_PATHS,
};
