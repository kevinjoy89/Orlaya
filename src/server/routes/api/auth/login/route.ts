import { jsonResponse } from "@/server/response";
import { getSettings } from "@/lib/localDb";
import bcrypt from "bcryptjs";
import { requestCookies } from "@/server/context";
import { setDashboardAuthCookie } from "@/lib/auth/dashboardSession";
import { isOidcConfigured } from "@/lib/auth/oidc";
import { isSamlConfigured } from "@/lib/auth/saml.js";
import { beginAttempt, checkLock, getClientIp } from "@/lib/auth/loginLimiter";
import { isTrustedLocalClient } from "@/lib/auth/localTrust";

const RESET_HINT = "Forgot password? Reset to default via Orlaya CLI → Settings → Reset Password to Default.";
const NO_STORE_HEADERS = { "Cache-Control": "no-store" };

export async function POST(request) {
  let attempt = null;
  try {
    const ip = getClientIp(request);
    const admission = beginAttempt(ip);
    if (admission.locked) {
      return jsonResponse(
        { error: `Too many failed attempts. Try again in ${admission.retryAfter}s. ${RESET_HINT}`, code: "locked", retryAfter: admission.retryAfter, resetHint: RESET_HINT },
        { status: 429, headers: { "Retry-After": String(admission.retryAfter) } }
      );
    }
    attempt = admission;

    const { password } = await request.json();
    const settings = await getSettings();

    // Default password is '123456' if not set
    const storedHash = settings.password;

    if (settings.authMode === "sso" || settings.authMode === "saml" || settings.authMode === "oidc") {
      const ssoType = settings.ssoType || (settings.authMode === "saml" ? "saml" : "oidc");
      if (ssoType === "saml" && isSamlConfigured(settings)) {
        return jsonResponse({ error: "Password login is disabled. Use SAML SSO sign in.", code: "sso_only_saml" }, { status: 403 });
      }
      if (ssoType === "oidc" && isOidcConfigured(settings)) {
        return jsonResponse({ error: "Password login is disabled. Use OIDC sign in.", code: "sso_only_oidc" }, { status: 403 });
      }
    }

    let isValid = false;
    if (storedHash) {
      isValid = await bcrypt.compare(password, storedHash);
    } else {
      // Use env var or default
      const initialPassword = process.env.INITIAL_PASSWORD || "123456";
      isValid = password === initialPassword;
    }

    // The bare default password ("123456") is public knowledge, so it must not
    // work for anyone but the desktop app itself: any other client on this
    // machine — a script, a browser page — would otherwise get a full
    // dashboard session and with it every stored provider credential.
    //
    // INITIAL_PASSWORD is exempt: the operator picked that value deliberately
    // for this deployment.
    const usesBareDefault = !storedHash && !process.env.INITIAL_PASSWORD;
    if (isValid && usesBareDefault && !isTrustedLocalClient(request)) {
      // No session is issued, and no hint is given about the stored state.
      return jsonResponse(
        {
          success: false,
          error: "The default password is only accepted by the desktop app. Set a dashboard password first.",
          code: "default_password_local_only",
          resetHint: RESET_HINT,
        },
        { status: 403, headers: NO_STORE_HEADERS }
      );
    }

    if (isValid) {
      attempt.succeed();

      const cookieStore = await requestCookies();
      await setDashboardAuthCookie(cookieStore, request);

      return jsonResponse({ success: true, mustChangePassword: false }, { headers: NO_STORE_HEADERS });
    }

    const { remainingBeforeLock } = attempt.fail();
    const postLock = checkLock(ip);
    if (postLock.locked) {
      return jsonResponse(
        { error: `Too many failed attempts. Try again in ${postLock.retryAfter}s. ${RESET_HINT}`, code: "locked", retryAfter: postLock.retryAfter, resetHint: RESET_HINT },
        { status: 429, headers: { "Retry-After": String(postLock.retryAfter) } }
      );
    }
    return jsonResponse(
      { error: `Invalid password. ${remainingBeforeLock} attempt(s) left before lockout.`, code: "invalid_password", remainingBeforeLock },
      { status: 401 }
    );
  } catch (error) {
    return jsonResponse({ error: error.message }, { status: 500 });
  } finally {
    // Nothing was compared when the request was refused or failed before the
    // comparison, so the slot goes back and the counters stay untouched
    attempt?.release();
  }
}
