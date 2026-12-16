import { jsonResponse, NO_STORE_HEADERS } from "@/server/response";
import { requestCookies } from "@/server/context";
import { setDashboardAuthCookie } from "@/lib/auth/dashboardSession";
import { hasShellIdentity } from "@/lib/auth/localTrust";
import { claimSsoSession } from "@/lib/auth/ssoHandoff";

/**
 * POST /api/auth/sso/claim - Take over a sign-in that finished in another
 * window.
 *
 * The desktop app runs the identity provider flow in its own window (that
 * window's User-Agent carries no guard token, so the provider never receives
 * it). The session cookie the callback sets only reaches the main window when
 * both webviews share their cookie store, so the finished identity is parked
 * in the gateway as well - this endpoint hands it to the main window and
 * sets the session cookie in that response.
 *
 * Only the desktop app may claim: the per-launch guard token in the
 * User-Agent proves that the caller is the app itself.
 */
export async function POST(request) {
  try {
    if (!hasShellIdentity(request)) {
      return jsonResponse({ error: "Unauthorized" }, { status: 403 });
    }
    const claims = claimSsoSession();
    if (!claims) {
      return jsonResponse({ claimed: false }, { status: 404, headers: NO_STORE_HEADERS });
    }
    const cookieStore = await requestCookies();
    await setDashboardAuthCookie(cookieStore, request, claims);
    return jsonResponse({ claimed: true }, { headers: NO_STORE_HEADERS });
  } catch (error) {
    console.log("Error claiming the SSO session:", error);
    return jsonResponse({ error: "Failed to claim the sign-in session" }, { status: 500 });
  }
}
