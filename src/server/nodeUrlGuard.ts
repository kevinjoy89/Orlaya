/**
 * Request-scoped SSRF guard for URLs the gateway fetches on the caller's behalf.
 *
 * Provider nodes store an operator-supplied baseUrl, and several routes fetch it
 * server-side. Those routes are reachable by any authenticated remote session, so
 * a stored internal URL would turn the gateway into an intranet probe. Local
 * callers keep self-hosted nodes (ollama-local and friends) working.
 *
 * @author Orlaya
 * @since 2026-11-21
 */
import { isLocalRequest } from "@/server/guard.js";
import { assertPublicUrlResolved } from "engine/utils/ssrfGuard.js";
import { AWS_REGION_PATTERN } from "engine/config/awsConstants.js";

/**
 * Decide whether a stored URL may be fetched for this request
 *
 * The check resolves the hostname, so a name that only *points* at an internal
 * address (a wildcard-DNS domain such as nip.io, or an attacker-controlled
 * domain with an A record aimed at 127.0.0.1) is rejected as well — a literal
 * check alone lets those through and the gateway becomes an intranet probe.
 *
 * @param {Request} request Incoming dashboard request
 * @param {string} url Target URL taken from a provider node or connection
 * @return {Promise<boolean>} True when the URL is allowed
 */
export async function isNodeUrlAllowed(request, url): Promise<boolean> {
  if (!url) return true;
  // No request context means no way to tell a remote caller from the local
  // host; refuse rather than silently opening the intranet to an unknown caller.
  if (!request) return false;
  if (isLocalRequest(request)) return true;
  try {
    await assertPublicUrlResolved(url);
    return true;
  } catch {
    return false;
  }
}

/**
 * Decide whether a stored AWS region may be interpolated into a hostname
 *
 * The region reaches `https://oidc.<region>.amazonaws.com` style templates, so a
 * value like "a@169.254.169.254:80/x" would retarget the request. Validated at
 * the write boundary as well as at each interpolation site.
 *
 * @param {unknown} region Stored providerSpecificData.region
 * @return {boolean} True when the region matches the AWS region pattern
 */
export function isAwsRegionAllowed(region: unknown): boolean {
  return typeof region === "string" && AWS_REGION_PATTERN.test(region);
}
