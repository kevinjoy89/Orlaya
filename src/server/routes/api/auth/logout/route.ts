import { jsonResponse } from "@/server/response";
import { requestCookies } from "@/server/context";
import { clearDashboardAuthCookie } from "@/lib/auth/dashboardSession";
import { isForgedBrowserWrite } from "@/server/guard";

export async function POST(request) {
  // A cross-site form POST can trigger this endpoint and the browser applies
  // the Set-Cookie that clears the session — a forced logout that needs no
  // credential at all. Reject cross-origin and same-site browser writes
  if (isForgedBrowserWrite(request)) {
    return jsonResponse({ error: "Cross-origin logout rejected" }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  const cookieStore = await requestCookies();
  clearDashboardAuthCookie(cookieStore);
  cookieStore.delete("oidc_state");
  cookieStore.delete("oidc_nonce");
  cookieStore.delete("oidc_code_verifier");
  return jsonResponse({ success: true }, { headers: { "Cache-Control": "no-store" } });
}
