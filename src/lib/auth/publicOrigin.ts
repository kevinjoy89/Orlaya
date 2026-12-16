// Public origin resolution for redirects and identity-provider callbacks.
//
// The origin decides where a redirect sends the browser and which redirect_uri
// is handed to the OIDC/SAML provider. It must therefore never be decided by
// a header any client can forge.
//
// The gateway listens on the loopback interface, so every client reaches it
// over a loopback socket and the "trust x-forwarded-* only from a loopback
// proxy" rule in the connection acceptor cannot tell a reverse proxy from a
// plain local client. A browser page pointed at the loopback interface can set
// x-forwarded-host itself (only Host is a forbidden header name), which made
// the redirect target — and the OIDC redirect_uri — attacker controlled.
//
// Resolution order:
//   1. an explicitly configured base URL (operator intent, never client input)
//   2. the Host header (the authority the client used to reach the gateway;
//      browsers do not let script replace it)
//   3. the request URL's own origin
//
// Deployments that sit behind a reverse proxy which rewrites Host can opt back
// into the forwarded headers with ORLAYA_TRUST_FORWARDED_HOST=1; that proxy
// must strip client-supplied x-forwarded-* headers first.

const TRUST_FORWARDED_ENV = "ORLAYA_TRUST_FORWARDED_HOST";

function trimTrailingSlashes(value: string): string {
  return (value || "").trim().replace(/\/+$/, "");
}

export function trustsForwardedHeaders(): boolean {
  return process.env[TRUST_FORWARDED_ENV] === "1";
}

/**
 * Resolve the origin a redirect may point at.
 *
 * @param request Incoming request
 * @param configuredBaseUrl Operator-configured base URL, when the deployment has one
 */
export function resolvePublicOrigin(request: any, configuredBaseUrl?: string | null): string {
  const configured = trimTrailingSlashes(configuredBaseUrl || "");
  if (configured) return configured;

  const headers = request?.headers;
  const get = (name: string) =>
    typeof headers?.get === "function" ? headers.get(name) || "" : "";

  if (trustsForwardedHeaders()) {
    const forwardedHost = get("x-forwarded-host");
    const forwardedProto = get("x-forwarded-proto");
    const host = forwardedHost || get("host");
    if (host) {
      const fallbackProto = new URL(request.url).protocol || "http:";
      const protocol = (forwardedProto || fallbackProto).replace(/:$/, "");
      return `${protocol}://${host}`.replace(/\/+$/, "");
    }
  } else {
    const host = get("host");
    if (host) {
      const protocol = (new URL(request.url).protocol || "http:").replace(/:$/, "");
      return `${protocol}://${host}`.replace(/\/+$/, "");
    }
  }

  return trimTrailingSlashes(new URL(request.url).origin);
}
