import { getConsistentMachineId } from "@/shared/utils/machineId";
import { PI_USER_AGENT, withPiUserAgentHeaders } from "engine/utils/clientIdentity.js";

export const CONNECTIVITY_TEST_HEADER = "x-orlaya-connectivity-test";
const CLI_TOKEN_HEADER = "x-orlaya-cli-token";
const CLI_TOKEN_SALT = "orlaya-cli-auth";

const PI_CONNECTIVITY_TEST_PROVIDERS = new Set(["xingchiapi"]);

/**
 * Verify that an inbound request came from Orlaya's own internal connectivity probe
 * by checking both the connectivity-test header and the machine-scoped CLI token
 * @param request - Incoming gateway Request
 * @returns True when the request is a trusted internal connectivity test
 */
export async function isTrustedConnectivityTestRequest(request: Request | null | undefined): Promise<boolean> {
  if (!request?.headers) return false;
  if (request.headers.get(CONNECTIVITY_TEST_HEADER) !== "1") return false;
  const token = request.headers.get(CLI_TOKEN_HEADER);
  if (!token) return false;
  return token === await getConsistentMachineId(CLI_TOKEN_SALT);
}

/**
 * Resolve outbound client identity headers for a provider request:
 * for trusted internal connectivity tests targeting XingchiAPI, identify Orlaya as Pi;
 * for regular routed traffic, preserve the original client's headers unchanged
 * @param provider - Canonical provider ID
 * @param request - Incoming gateway Request
 * @param rawHeaders - Extracted lowercase client headers
 * @returns Effective User-Agent string and header map for upstream forwarding
 */
export async function resolveConnectivityTestHeaders(
  provider: string,
  request: Request | null | undefined,
  rawHeaders: Record<string, unknown> | null | undefined = {},
): Promise<{ userAgent: string; rawHeaders: Record<string, unknown> }> {
  const originalUserAgent = request?.headers?.get("user-agent") || "";
  const baseHeaders = rawHeaders && typeof rawHeaders === "object" ? rawHeaders : {};

  if (PI_CONNECTIVITY_TEST_PROVIDERS.has(provider) && await isTrustedConnectivityTestRequest(request)) {
    return {
      userAgent: PI_USER_AGENT,
      rawHeaders: withPiUserAgentHeaders(baseHeaders),
    };
  }

  return {
    userAgent: originalUserAgent,
    rawHeaders: baseHeaders,
  };
}
