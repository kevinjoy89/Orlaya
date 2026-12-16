import { redirectResponse } from "@/server/response";
import { requestCookies } from "@/server/context";
import { getSettings } from "@/lib/localDb";
import {
  getSamlBaseUrl,
  isSamlConfigured,
  pickSamlDisplayName,
  pickSamlEmail,
  validateSamlResponse,
} from "@/lib/auth/saml.js";
import { setDashboardAuthCookie } from "@/lib/auth/dashboardSession";
import { parkSsoSession } from "@/lib/auth/ssoHandoff";
import { beginAttempt, getClientIp } from "@/lib/auth/loginLimiter";

export async function POST(request) {
  const settings = await getSettings();
  const origin = getSamlBaseUrl(request, settings);
  const ip = getClientIp(request);

  const attempt = beginAttempt(ip);
  if (attempt.locked) {
    return redirectResponse(
      new URL(
        `/login?error=${encodeURIComponent(`Too many failed attempts. Try again in ${attempt.retryAfter}s.`)}`,
        origin
      )
    );
  }

  try {
    const cookieStore = await requestCookies();
    const storedRequestId = cookieStore.get("saml_state")?.value || "";

    // Always clear saml_state cookie after attempt
    cookieStore.delete("saml_state");

    const formData = await request.formData();
    const SAMLResponse = formData.get("SAMLResponse");

    if (!SAMLResponse) {
      attempt.fail();
      return redirectResponse(new URL("/login?error=saml_missing_response", origin));
    }

    if (!isSamlConfigured(settings)) {
      attempt.fail();
      return redirectResponse(new URL("/login?error=saml_not_configured", origin));
    }

    const profile = await validateSamlResponse(request, { SAMLResponse }, storedRequestId, settings);

    const samlEmail = pickSamlEmail(profile, settings) || null;
    const samlName = pickSamlDisplayName(profile, settings) || "SAML user";

    attempt.succeed();

    const claims = {
      saml: true,
      samlEmail,
      samlName,
    };
    // The desktop app runs this flow in its own window, so the session is
    // parked as well: the main window claims it (see /api/auth/sso/claim).
    parkSsoSession(claims);
    await setDashboardAuthCookie(cookieStore, request, claims);

    return redirectResponse(new URL("/dashboard", origin));
  } catch (error) {
    attempt.fail();
    return redirectResponse(
      new URL(`/login?error=${encodeURIComponent(error.message || "saml_acs_failed")}`, origin)
    );
  } finally {
    attempt.release();
  }
}
