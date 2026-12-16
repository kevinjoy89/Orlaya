// Local trust model for the desktop gateway.
//
// "Loopback" is not a trust boundary: every process on the machine — and every
// web page the user happens to have open, through their browser — can reach
// 127.0.0.1 and talk to the gateway. What separates the desktop app from all
// of those is shell identity: the per-launch guard token the shell injects into
// its webview's user agent. A request that carries it was issued by the app
// the user launched.
//
// Three inputs decide how much a request is trusted:
//
//   * shell identity — the app itself; trusted in every mode.
//   * trusted proxy  — the deployment publishes the dashboard through a reverse
//     proxy, so the end user is remote. Every request that is not the app then
//     counts as remote, even when it arrives over loopback from the proxy.
//   * standalone mode — the gateway runs without a shell (development), where
//     the loopback peer address is the only proof available.
import { hasTrustedPeerHeaders } from "./trustedPeer.js";

export const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "::1"]);

export const GUARD_UA_PREFIX = "OrlayaGuard/";

/** The shell's per-launch guard token is present only in a shell deployment. */
export function hasValidGuardToken(ua) {
  const token = process.env.ORLAYA_PANEL_GUARD_TOKEN || "";
  if (!token) return false;
  return typeof ua === "string" && ua.includes(`${GUARD_UA_PREFIX}${token}`);
}

/**
 * Accepts a Host header, a URL hostname or a raw socket address. Splitting on
 * the first colon only works for IPv4 and would reduce every IPv6 form to "",
 * so a dual-stack listener handing back ::ffff:127.0.0.1 would not read as
 * loopback.
 */
export function isLoopbackHostname(h) {
  if (!h) return false;
  let name = String(h).trim().toLowerCase();
  if (name.startsWith("[")) {
    const end = name.indexOf("]");
    if (end === -1) return false;
    name = name.slice(1, end);
  } else if (name.indexOf(":") !== -1 && name.indexOf(":") === name.lastIndexOf(":")) {
    name = name.slice(0, name.indexOf(":"));
  }
  if (name.startsWith("::ffff:")) name = name.slice(7);
  return LOOPBACK_HOSTS.has(name);
}

/**
 * True when the request's peer address is loopback.
 *
 * x-9r-real-ip is only trustworthy when the connection acceptor stamped it;
 * the acceptor trusts forwarding headers from a loopback proxy, so this stays
 * "the caller is on this machine" and nothing more.
 */
export function isLoopbackPeer(request) {
  if (!request?.headers?.get) return false;
  if (hasTrustedPeerHeaders(request)) {
    // Behind a loopback reverse proxy the client has a say in that address: an
    // appending proxy keeps a seeded first hop and X-Real-IP often passes
    // through untouched, so a proxy hop is no proof of a caller on this machine
    if (request.headers.get("x-9r-via-proxy")) return false;
    return isLoopbackHostname(request.headers.get("x-9r-real-ip"));
  }
  // No peer proof: the request did not pass the connection-level acceptor.
  // Host is spoofable, so this stays confined to development.
  if (process.env.NODE_ENV === "development") {
    return isLoopbackHostname(request.headers.get("host"));
  }
  return false;
}

/** True when the gateway runs inside the desktop shell. */
export function isShellDeployment() {
  return process.env.ORLAYA_PANEL_GUARD === "1" && Boolean(process.env.ORLAYA_PANEL_GUARD_TOKEN);
}

/**
 * True when the request was issued by the desktop app itself.
 *
 * Only the per-launch guard token counts: the legacy `x-orlaya-client` header
 * is public knowledge, so any local process can send it.
 */
export function hasShellIdentity(request) {
  const ua = request?.headers?.get?.("user-agent") || "";
  return hasValidGuardToken(ua);
}

// The trusted reverse proxy switch. A deployment published through a proxy has
// remote end users, so "arrived over loopback" no longer means "this machine's
// own user".
let trustedProxyEnabled = process.env.ORLAYA_TRUSTED_PROXY === "1";

export function isTrustedProxyEnabled() {
  return trustedProxyEnabled;
}

export function setTrustedProxyEnabled(value) {
  trustedProxyEnabled = Boolean(value);
}

/**
 * Apply the persisted setting. The environment variable is the operator's
 * explicit choice, so it can only turn the switch on.
 */
export function applyTrustedProxySetting(settings) {
  if (process.env.ORLAYA_TRUSTED_PROXY === "1") {
    trustedProxyEnabled = true;
    return;
  }
  if (settings && typeof settings === "object" && settings.trustedProxy !== undefined) {
    trustedProxyEnabled = settings.trustedProxy === true;
  }
}

/**
 * True when the request may be treated as "this machine's own user".
 *
 * The desktop app always qualifies (shell identity). A standalone gateway
 * without a shell falls back to the loopback peer, because there is no better
 * proof available there. A shell deployment does not: only the app itself is
 * trusted, and a deployment published through a reverse proxy trusts nobody
 * but the app.
 */
export function isTrustedLocalClient(request) {
  if (hasShellIdentity(request)) return true;
  if (trustedProxyEnabled) return false;
  if (isShellDeployment()) return false;
  return isLoopbackPeer(request);
}

/**
 * True when the request must be handled as coming from a remote client.
 *
 * A trusted reverse proxy deployment publishes the gateway beyond this
 * machine, so the loopback socket is the proxy hop and not the end user.
 */
export function isRemoteOnlyDeployment(request) {
  if (!trustedProxyEnabled) return false;
  return !hasShellIdentity(request);
}
