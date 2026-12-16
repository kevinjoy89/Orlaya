// Application dispatch pipeline for the gateway process.
//
// Order mirrors the previous runtime exactly:
//   1. mimo login proxy (ran in the legacy proxy file, before the guard)
//   2. dashboard guard (pre-rewrite pathnames, pre-rewrite public lists)
//   3. rewriteToAppPath + route dispatch (auto-OPTIONS / HEAD fallback / 405)
//   4. static + panel fallbacks (public assets, panel pages, manifest)
//   5. 404 for anything else
import { Router, dispatchRoute } from "./router.js";
import { ROUTE_REGISTRATIONS } from "./routes/registry.js";
import { rewriteToAppPath } from "./rewrites.js";
import { dispatchMimoProxy } from "./mimoProxy.js";
import { dispatchGuard } from "./guard.js";
import { servePublicAsset, servePanelPage, servePanelAsset, staticMethodResponse } from "./static.js";
import { isRoutedInferenceRequest, recordRoutedResponse } from "./quickPanel/routingOutcome.js";

const NOT_FOUND_HTML = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>404 Not Found</title></head><body><h1>404 Not Found</h1></body></html>";

export interface DispatchOptions {
  /** Payload directory used to resolve public/ and panel/ assets. */
  rootDir: string;
}

export interface GatewayApp {
  /** Entry point for one request, after connection-level handling. */
  dispatch(request: Request): Promise<Response>;
  /** Router instance (exposed for tests and the stray-action check). */
  router: Router;
}

function notFoundHtml() {
  return new Response(NOT_FOUND_HTML, {
    status: 404,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

function createManifestResponse(manifestModule, method) {
  const manifestObject = typeof manifestModule.default === "function" ? manifestModule.default() : manifestModule.default;
  return staticMethodResponse(method, JSON.stringify(manifestObject), {
    status: 200,
    headers: { "content-type": "application/manifest+json" },
  });
}

// The public LLM API lives under the same prefix but is not part of the
// dashboard control plane.
const PUBLIC_LLM_API_PREFIXES = ["/api/v1", "/api/v1beta"];

function isDashboardApiPath(pathname: string): boolean {
  if (!pathname.startsWith("/api/")) return false;
  return !PUBLIC_LLM_API_PREFIXES.some((p) => pathname === p || pathname.startsWith(`${p}/`));
}

/**
 * Mark a dashboard API response as not cacheable.
 *
 * Several dashboard endpoints hand out credentials - the tool configurations
 * that embed a gateway key, the speed test target, the key reveal - and a
 * cached copy would write those secrets to disk. Handlers may still set their
 * own Cache-Control; this only fills in the default.
 */
function withNoStore(response: Response, pathname: string): Response {
  if (!response || !isDashboardApiPath(pathname)) return response;
  if (response.headers.get("cache-control")) return response;
  // A null-body status must not be rebuilt with a body.
  const status = response.status;
  if (status === 101 || status === 204 || status === 205 || status === 304) return response;
  const headers = new Headers(response.headers);
  headers.set("cache-control", "no-store");
  return new Response(response.body, { status, statusText: response.statusText, headers });
}

export function createGatewayApp(options: DispatchOptions): GatewayApp {
  const router = new Router(ROUTE_REGISTRATIONS);
  // Resolved lazily so the module graph of src/server/manifest.ts stays light.
  let manifestModulePromise = null;

  async function dispatch(request) {
    const debug = process.env.ORLAYA_DEBUG_BRIDGE === "1";
    const rawUrl = new URL(request.url);
    const pathname = rawUrl.pathname;
    if (debug) console.log(`[dispatch] ${request.method} ${pathname}`);

    // 1. Mimo login proxy — engaged only by the 9r_mimo_login cookie. Any
    //    cookie clears it queues land in the request-state jar, which the
    //    bridge merges into the final response no matter which branch runs.
    const mimo = await dispatchMimoProxy(request);
    if (debug) console.log(`[dispatch] mimo done response=${Boolean(mimo.response)}`);
    if (mimo.response) return mimo.response;

    // 2. Dashboard guard (pre-rewrite pathnames).
    const guardResponse = await dispatchGuard(request);
    if (debug) console.log(`[dispatch] guard done response=${Boolean(guardResponse)}`);
    if (guardResponse) return withNoStore(guardResponse, pathname);

    // 3. Rewrite aliases, then route dispatch.
    const appPath = rewriteToAppPath(pathname);
    const match = router.match(appPath);
    if (debug) console.log(`[dispatch] match=${Boolean(match)} pattern=${match?.registration.pattern ?? "-"}`);
    if (match) {
      const response = await dispatchRoute(request, match.registration, match.params);
      if (debug) console.log(`[dispatch] handler done status=${response?.status}`);
      // Count one final outcome per routed inference request, after fallbacks
      // have produced the response the client actually receives.
      if (isRoutedInferenceRequest(request.method, appPath)) {
        void recordRoutedResponse(response).catch(() => {});
      }
      return withNoStore(response, pathname);
    }
    if (debug) console.log("[dispatch] no route, falling back to static/404");

    // 4. Static + panel fallbacks (post-guard: dashboard pages already gated).
    if (pathname === "/manifest.webmanifest") {
      if (!manifestModulePromise) manifestModulePromise = import("@/server/manifest");
      return createManifestResponse(await manifestModulePromise, request.method);
    }
    if (pathname === "/favicon.ico") {
      const favicon = await servePublicAsset(options, "/favicon.ico", request.method);
      if (favicon) return favicon;
    }
    const panelAsset = await servePanelAsset(options, pathname, request.method);
    if (panelAsset) return panelAsset;
    const publicAsset = await servePublicAsset(options, pathname, request.method);
    if (publicAsset) return publicAsset;
    const panelPage = await servePanelPage(options, pathname, request.method);
    if (panelPage) return panelPage;

    // 5. Unknown path.
    return notFoundHtml();
  }

  return { dispatch, router };
}
