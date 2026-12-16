import { jsonResponse } from "@/server/response";
import { isLocalRequest } from "@/server/guard";
import { isNodeUrlAllowed } from "@/server/nodeUrlGuard.js";
import { fetchPublic } from "engine/utils/ssrfGuard.js";
import { createProviderConnection } from "@/models";

const GITLAB_DEFAULT_BASE = "https://gitlab.com";

/**
 * POST /api/oauth/gitlab/pat
 * Authenticate GitLab Duo with a Personal Access Token (PAT)
 */
export async function POST(request) {
  try {
    let body;
    try {
      body = await request.json();
    } catch {
      return jsonResponse({ error: "Invalid request body" }, { status: 400 });
    }

    const { token, baseUrl } = body;
    if (!token?.trim()) {
      return jsonResponse({ error: "Personal Access Token is required" }, { status: 400 });
    }

    const base = (baseUrl?.trim() || GITLAB_DEFAULT_BASE).replace(/\/$/, "");
    // baseUrl comes from the request body and is fetched server-side
    if (!await isNodeUrlAllowed(request, base)) {
      return jsonResponse({ error: "URL not allowed" }, { status: 400 });
    }

    // Verify token by fetching current user; use fetchPublic for remote callers to block redirect and DNS rebinding SSRF
    const fetcher = isLocalRequest(request) ? fetch : fetchPublic;
    const userRes = await fetcher(`${base}/api/v4/user`, {
      headers: { "Private-Token": token.trim(), Accept: "application/json" },
    });

    if (!userRes.ok) {
      const err = await userRes.text();
      return jsonResponse({ error: `GitLab token verification failed: ${err}` }, { status: 401 });
    }

    const user = await userRes.json();
    const email = user.email || user.public_email || "";

    await createProviderConnection({
      provider: "gitlab",
      authType: "oauth",
      accessToken: token.trim(),
      refreshToken: null,
      expiresAt: null,
      email,
      displayName: user.name || user.username || email,
      testStatus: "active",
      providerSpecificData: {
        username: user.username || "",
        email,
        name: user.name || "",
        baseUrl: base,
        authKind: "personal_access_token",
      },
    });

    return jsonResponse({ success: true });
  } catch (error) {
    console.error("GitLab PAT auth error:", error);
    return jsonResponse({ error: error.message }, { status: 500 });
  }
}
