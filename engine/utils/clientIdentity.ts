/**
 * Client identity header forwarding and Pi client identification helpers
 */

// Matches the official Pi coding agent User-Agent format recognized by clientDetector and upstream gateways
export const PI_USER_AGENT = "pi/0.52.1 (darwin; node/v26.13.0; arm64)";

// Safe client identity headers forwarded to gateways that inspect caller software
export const CLIENT_IDENTITY_HEADERS: Record<string, string> = {
  "user-agent": "User-Agent",
  "x-title": "X-Title",
  "http-referer": "HTTP-Referer",
  "x-client-name": "X-Client-Name",
  "x-client-version": "X-Client-Version",
};

const FORWARD_CLIENT_IDENTITY_PROVIDERS = new Set(["sharellm", "xingchiapi", "openminds"]);

function isCompatibleProviderId(provider: unknown): boolean {
  return (
    typeof provider === "string" &&
    (provider.startsWith("openai-compatible-") || provider.startsWith("anthropic-compatible-"))
  );
}

/**
 * Check whether upstream requests for a provider should forward safe client identity headers
 * @param provider - Canonical provider ID
 * @param config - Optional provider transport config
 * @returns True when client identity headers should be forwarded
 */
export function shouldForwardClientIdentity(provider: unknown, config: any = null): boolean {
  if (isCompatibleProviderId(provider)) return true;
  if (typeof provider === "string" && FORWARD_CLIENT_IDENTITY_PROVIDERS.has(provider)) return true;
  return config?.quirks?.forwardClientIdentity === true;
}

/**
 * Forward whitelisted client identity headers from credentials.rawHeaders onto outbound headers
 * without overwriting headers already set by the provider transport
 * @param headers - Mutable outbound request headers map
 * @param provider - Canonical provider ID
 * @param credentials - Provider credentials containing optional rawHeaders
 * @param config - Optional provider transport config
 */
export function applyClientIdentityHeaders(
  headers: Record<string, string>,
  provider: unknown,
  credentials: any,
  config: any = null,
): void {
  if (!shouldForwardClientIdentity(provider, config)) return;
  const rawHeaders = credentials?.rawHeaders;
  if (!rawHeaders || typeof rawHeaders !== "object") return;

  const existingLower = new Set(Object.keys(headers).map((k) => k.toLowerCase()));
  for (const [k, v] of Object.entries(rawHeaders)) {
    const lowerKey = k.toLowerCase();
    const targetName = CLIENT_IDENTITY_HEADERS[lowerKey];
    if (targetName && !existingLower.has(lowerKey) && typeof v === "string" && v.trim()) {
      headers[targetName] = v.trim();
      existingLower.add(lowerKey);
    }
  }
}

/**
 * Return a shallow copy of rawHeaders with User-Agent set to the Pi identity
 * @param rawHeaders - Original lowercase or mixed-case header map
 * @returns Cloned header map with lowercase user-agent set to PI_USER_AGENT
 */
export function withPiUserAgentHeaders(
  rawHeaders: Record<string, unknown> | null | undefined = {},
): Record<string, unknown> {
  const next: Record<string, unknown> = {};
  if (rawHeaders && typeof rawHeaders === "object") {
    for (const [k, v] of Object.entries(rawHeaders)) {
      if (k.toLowerCase() === "user-agent") continue;
      next[k] = v;
    }
  }
  next["user-agent"] = PI_USER_AGENT;
  return next;
}
