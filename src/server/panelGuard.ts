// Connection-level panel guard, ported from custom-server.js.
//
// Desktop-shell-only: enabled when the gateway process is launched with
// ORLAYA_PANEL_GUARD=1 (injected by the Tauri shell). Browser-originated HTML
// requests without a shell identity get no HTTP response at all — the socket is
// cut. CLI (/v1, /api), OAuth callbacks (/callback) and the desktop webview are
// unaffected.
import { GUARD_UA_PREFIX, hasValidGuardToken } from "@/lib/auth/localTrust";

export const PANEL_CLIENT_HEADER = "x-orlaya-client";
export const PANEL_CLIENT_VALUE = "orlaya-app";

export { GUARD_UA_PREFIX, hasValidGuardToken };

/**
 * Desktop-window recognition: Tauri's per-launch random token (strongest) or
 * the explicit client header. Browsers carry neither and are cut.
 */
export function isBlockedPanelRequest(req) {
  const ua = req.headers["user-agent"] || "";
  const hasClient =
    hasValidGuardToken(ua) ||
    req.headers[PANEL_CLIENT_HEADER] === PANEL_CLIENT_VALUE;
  if (hasClient) return false;
  const accept = req.headers.accept || "";
  if (!accept.includes("text/html")) return false;
  const path = (req.url || "/").split("?")[0];
  if (path === "/callback" || path.startsWith("/callback/") ||
      path.startsWith("/v1") || path.startsWith("/api")) return false;
  return true;
}

/**
 * Multipart POST that matches no route handler is answered with a bare 404
 * instead of reaching the router. Desktop-only: only when
 * ORLAYA_PANEL_GUARD=1. `hasRoute` is injected by the caller (the router); the
 * legacy fallback rule (anything outside /v1 and /api) is kept for callers
 * without a router.
 */
export function isStrayMultipartPost(req, hasRoute = null) {
  if ((req.method || "").toUpperCase() !== "POST") return false;
  const contentType = (req.headers["content-type"] || "").toLowerCase();
  if (!contentType.startsWith("multipart/form-data")) return false;
  const pathname = (req.url || "/").split("?")[0];
  if (hasRoute) {
    return !hasRoute(pathname);
  }
  return !pathname.startsWith("/v1") && !pathname.startsWith("/api");
}

/**
 * Desktop-shell startup check: the payload refuses to run outside the shell.
 * Reads process.env live (not module-load constants) so tests and runtime see
 * the same semantics.
 */
export function isShellLaunchEnv() {
  return process.env.ORLAYA_PANEL_GUARD === "1" && Boolean(process.env.ORLAYA_PANEL_GUARD_TOKEN);
}
