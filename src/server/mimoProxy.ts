// Framework-agnostic port of the Xiaomi account session-login proxy that used
// to live in the legacy proxy file. Contract is unchanged:
// session state travels in the httpOnly 9r_mimo_login cookie, the branch only
// engages when a dashboard session is valid (a forged cookie must never turn
// the app into an unauthenticated forwarder), and no URL-carried session.
//
// Result shape: `response` set = short-circuit with that response;
// `response` null = continue into the guard. Cookie clears ride on the
// request-state jar (see queueClearCookie) so the bridge appends them to
// whatever response this exchange ends up producing.
import {
  sessionFromRequest,
  isAccountProxyPath,
  isMimoTakeoverPath,
  takeoverUpstreamPath,
  proxyAccountRequest,
  runTakeover,
  attachSessionCookie,
  originOf,
} from "@/lib/mimoLoginSession";
import { isAuthenticated, dispatchGuard } from "./guard.js";
import { currentRequestState } from "./context.js";

export const MIMO_LOGIN_COOKIE = "9r_mimo_login";

/**
 * Queue the clear-cookie header on the request-state jar. The legacy proxy
 * attached it to the middleware sentinel, which the runtime merged into the final
 * response regardless of the routing outcome (route, static, or 404) — the jar
 * is the single merge point with the same reach.
 */
function queueClearCookie() {
  const state = currentRequestState();
  state?.cookies.setCookieValues.push(`${MIMO_LOGIN_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`);
}

function log(message, ...rest) {
  console.log(`${new Date().toISOString().slice(11, 23)} [mimo-login] ${message}`, ...rest);
}

/** Guard verdict for a request whose mimo session must be cleared. */
async function guardWithClearedCookie(request) {
  queueClearCookie();
  return { response: await dispatchGuard(request), extraCookies: [] };
}

export interface MimoProxyResult {
  response: Response | null;
  extraCookies: string[];
}

/**
 * Mimo login pipeline stage. Runs BEFORE the dashboard guard, exactly like the
 * legacy proxy did.
 */
export async function dispatchMimoProxy(request): Promise<MimoProxyResult> {
  const cookies = request.headers.get("cookie") || "";
  const hasSessionCookie = cookies.includes(`${MIMO_LOGIN_COOKIE}=`);
  const { pathname, search } = new URL(request.url);

  if (hasSessionCookie && !(await isAuthenticated(request))) {
    // Forged or stale session cookie without dashboard auth — drop it early.
    return guardWithClearedCookie(request);
  }

  if (!hasSessionCookie && /^\/(fe\/|pass)/.test(pathname)) {
    // Anomaly: a login-flow XHR arrived without the session — the classic
    // cause of silent SPA "Something went wrong" 404s. Narrow to login paths
    // so unrelated unknown routes don't spam this.
    log(`no-session ${pathname} (cookie header: ${cookies ? cookies.slice(0, 80) : "<none>"})`);
  }

  if (hasSessionCookie) {
    const sess = sessionFromRequest(request);
    if (sess) {
      const origin = originOf(request);
      try {
        if (isMimoTakeoverPath(pathname)) {
          const upstreamUrl = `${sess.upstreamBase}${takeoverUpstreamPath(pathname)}${search || ""}`;
          return { response: attachSessionCookie(await runTakeover(sess, upstreamUrl, origin), sess), extraCookies: [] };
        }
        if (isAccountProxyPath(pathname)) {
          return { response: attachSessionCookie(await proxyAccountRequest(sess, request, origin), sess), extraCookies: [] };
        }
      } catch (e) {
        log("proxy error:", e?.message || e);
        return { response: new Response(new TextEncoder().encode("mimo login proxy error"), { status: 502 }), extraCookies: [] };
      }
    } else {
      // Anomaly (should not happen in a healthy flow): cookie present but unparseable.
      log(`session cookie undecodable — falling through (${pathname})`);
    }
  }

  // Cookie present but the request was not consumed by the login flow — the
  // session is expired/invalid or the flow already ended: clear it on the way
  // past while still serving the guard's verdict (mirrors src/proxy.tsx).
  if (hasSessionCookie) {
    return guardWithClearedCookie(request);
  }

  return { response: null, extraCookies: [] };
}
