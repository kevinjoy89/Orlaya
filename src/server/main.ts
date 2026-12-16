// Gateway process entry: explicit node:http listener, connection-level guard,
// peer-header stamping, h2c downgrade and lifecycle management.
//
// The gateway owns its listener directly. It preserves the required request
// boundary and transport behaviors:
//   - the client IP is derived from the TCP socket (unspoofable) and client
//     forwarding headers are stripped; forwarding headers are trusted only
//     from a loopback reverse proxy,
//   - the desktop panel guard cuts browser HTML requests without shell
//     identity at the connection level,
//   - action-shaped POSTs that match no route handler get a bare 404,
//   - JBR clients can still upgrade h2c and get an HTTP/1.1 replay.
import http from "node:http";
import crypto from "node:crypto";
import { createGatewayApp } from "./app.js";
import { handleExchange } from "./http.js";
import { isBlockedPanelRequest, isStrayMultipartPost, isShellLaunchEnv } from "./panelGuard.js";
import { bootstrapGatewayProcess } from "./bootstrap.js";
import { rewriteToAppPath } from "./rewrites.js";
import { checkAndAutoSyncPricing } from "@/lib/db/repos/pricingRepo.js";

// Per-process secret proving x-9r-real-ip was stamped here rather than sent by
// the client. A process that skips this entry cannot produce a matching header
// even if the env var is inherited. Named like x-orlaya-cli-token so the
// request-detail header sanitizer redacts it too.
const PEER_TOKEN = crypto.randomBytes(24).toString("hex");
process.env.NINEROUTER_PEER_TOKEN = PEER_TOKEN;

const loggedStrayPaths = new Set();

// The h2c upgrade path buffers the whole request body in memory before replaying
// it as HTTP/1.1, so an oversized upgrade is a memory amplifier. Normal HTTP/1.1
// requests stream from the socket and are unaffected by this bound.
const MAX_H2C_BODY_BYTES = 32 * 1024 * 1024;

// Node's `Response.json` omits the charset parameter used by the existing
// route wire contract, so patch only its implicit content type.
// Route handlers that set their own content-type keep full control — only the
// implicit default is aligned. Idempotent so double imports stay harmless.
if (!((Symbol.for("orlaya.responseJsonPatched")) in globalThis)) {
  (globalThis as any)[Symbol.for("orlaya.responseJsonPatched")] = true;
  const originalJson = Response.json;
  Response.json = function (body, init) {
    const headers = new Headers(init?.headers ?? {});
    if (!headers.has("content-type")) {
      headers.set("content-type", "application/json;charset=utf-8");
      return originalJson.call(this, body, { ...init, headers });
    }
    return originalJson.call(this, body, init);
  };
}

export interface GatewayServerOptions {
  port: number;
  host?: string;
  /** Payload root used for public/ and panel/ assets. Defaults to cwd. */
  rootDir?: string;
}

/** Stamp the trusted peer headers onto an incoming request (exported for tests). */
export function stampPeerHeaders(nodeReq) {
  const socketIp = nodeReq.socket && nodeReq.socket.remoteAddress ? nodeReq.socket.remoteAddress : "";
  const xff = nodeReq.headers["x-forwarded-for"];
  const xRealIp = nodeReq.headers["x-real-ip"];
  const viaProxy = !!(xff || xRealIp);
  const isLoopbackProxy = socketIp === "127.0.0.1" || socketIp === "::1" || socketIp === "::ffff:127.0.0.1";
  // Trust forwarding headers only when the TCP peer is a local reverse proxy.
  // Direct/public sockets remain keyed by the unspoofable peer address.
  const proxyIp = xRealIp || (xff ? String(xff).split(",")[0].trim() : "");
  const ip = isLoopbackProxy && proxyIp ? proxyIp : socketIp;
  delete nodeReq.headers["x-9r-real-ip"];
  delete nodeReq.headers["x-forwarded-for"];
  // x-real-ip is equally client-forgeable; already consumed above.
  delete nodeReq.headers["x-real-ip"];
  // x-forwarded-host / -proto are just as forgeable, and getPublicOrigin() builds
  // the OIDC redirect_uri from them: a direct client could otherwise steer the
  // callback at a host it controls. Only a loopback reverse proxy may supply
  // them, matching the rule applied to the address headers above.
  if (!isLoopbackProxy) {
    delete nodeReq.headers["x-forwarded-host"];
    delete nodeReq.headers["x-forwarded-proto"];
  }
  delete nodeReq.headers["x-9r-via-proxy"];
  delete nodeReq.headers["x-9r-peer-token"];
  nodeReq.headers["x-9r-real-ip"] = ip;
  nodeReq.headers["x-9r-peer-token"] = PEER_TOKEN;
  if (viaProxy) nodeReq.headers["x-9r-via-proxy"] = "1";
}

/** Connection-level pre-checks shared by normal requests and h2c replays. */
export function connectionGate(nodeReq, nodeRes, routerHasRoute) {
  if (process.env.ORLAYA_PANEL_GUARD === "1" && isStrayMultipartPost(nodeReq, routerHasRoute)) {
    // Log each path once: this is the only clue about who is hitting a
    // nonexistent endpoint (framework errors do not include the URL).
    const strayPath = (nodeReq.url || "/").split("?")[0];
    if (!loggedStrayPaths.has(strayPath)) {
      loggedStrayPaths.add(strayPath);
      console.warn(`[edge] 404 action-shaped POST ${strayPath} (no matching route, blocked)`);
    }
    nodeRes.statusCode = 404;
    nodeRes.setHeader("content-type", "text/plain; charset=utf-8");
    nodeRes.end("Not Found");
    return false;
  }
  if (process.env.ORLAYA_PANEL_GUARD === "1" && isBlockedPanelRequest(nodeReq)) {
    const socket = nodeRes.socket as import("node:net").Socket | null;
    if (!socket) return true;
    try { socket.write("IRTR/1.1 9\r\n\r\n"); } catch { /* peer already gone */ }
    socket.destroy();
    return false;
  }
  return true;
}

/**
 * Create the gateway HTTP server without listening. Exposed for tests and for
 * embedding; runStandalone() performs the actual shell-gated launch.
 */
export async function createGatewayServer(options: GatewayServerOptions) {
  const rootDir = options.rootDir ?? process.cwd();
  const app = createGatewayApp({ rootDir });
  const routerHasRoute = (pathname) => {
    // Route matching happens on the rewritten path, mirroring the legacy
    // manifest matcher that custom-server.js applied to the app tree.
    return app.router.hasRoute(rewriteToAppPath(pathname)) || app.router.hasRoute(pathname);
  };

  const server = http.createServer((nodeReq, nodeRes) => {
    if (!connectionGate(nodeReq, nodeRes, routerHasRoute)) return;
    stampPeerHeaders(nodeReq);
    handleExchange(nodeReq, nodeRes, (request) => app.dispatch(request), options.port).catch((error) => {
      console.error("[gateway] exchange failed:", error?.stack || error);
      nodeRes.destroy();
    });
  });

  // JBR 25 sends h2c upgrades that an HTTP/1.1 server would otherwise close.
  // Replay the upgraded request through the same handler as HTTP/1.1 traffic.
  server.on("upgrade", (nodeReq, socketArg, head) => {
    const socket = socketArg as import("node:net").Socket;
    if (process.env.ORLAYA_DEBUG_BRIDGE === "1") {
      console.log(`[bridge] upgrade event method=${nodeReq.method} upgrade=${nodeReq.headers.upgrade} head=${head?.length ?? 0}`);
    }
    if (String(nodeReq.headers.upgrade || "").toLowerCase() !== "h2c") {
      socket.destroy();
      return;
    }
    const contentLength = Number(nodeReq.headers["content-length"] || 0);
    if (!Number.isSafeInteger(contentLength) || contentLength < 0) {
      socket.destroy();
      return;
    }
    if (contentLength > MAX_H2C_BODY_BYTES) {
      // Refuse rather than buffer: the whole body is held in `chunks` below
      socket.destroy();
      return;
    }
    const chunks: Buffer[] = [head as Buffer];
    let received = head.length;
    const serve = () => {
      if (process.env.ORLAYA_DEBUG_BRIDGE === "1") console.log("[bridge] serve() entered");
      const replay = new http.IncomingMessage(socket);
      Object.assign(replay, { method: nodeReq.method, url: nodeReq.url, headers: nodeReq.headers, complete: true });
      if (received) replay.push(Buffer.concat(chunks, received).subarray(0, contentLength) as Buffer);
      replay.push(null);
      const res = new http.ServerResponse(replay);
      res.shouldKeepAlive = false;
      res.assignSocket(socket);
      res.once("finish", () => socket.end());
      Promise.resolve().then(() => {
        if (process.env.ORLAYA_DEBUG_BRIDGE === "1") console.log("[bridge] h2c microtask entered");
        if (!connectionGate(replay, res, routerHasRoute)) return;
        stampPeerHeaders(replay);
        return handleExchange(replay, res, (request) => app.dispatch(request), options.port);
      }).catch((error) => {
        console.error("Failed to downgrade h2c request", error);
        socket.destroy();
      });
    };
    if (received >= contentLength) {
      try {
        serve();
      } catch (error) {
        console.error("Failed to serve h2c upgrade", error);
        socket.destroy();
      }
    } else {
      socket.on("data", function readBody(chunk: Buffer) {
        chunks.push(chunk);
        received += chunk.length;
        // content-length is attacker-supplied, so enforce the bound on the bytes
        // actually received as well
        if (received > MAX_H2C_BODY_BYTES) {
          socket.off("data", readBody);
          socket.destroy();
          return;
        }
        if (received < contentLength) return;
        socket.off("data", readBody);
        serve();
      });
      socket.resume();
    }
    delete nodeReq.headers.upgrade;
    delete nodeReq.headers["http2-settings"];
    nodeReq.headers.connection = "close";
  });

  return server;
}

/** Parse and validate CLI arguments; invalid values must refuse startup. */
export function parseStandaloneArgs(argv) {
  const args = { port: NaN, host: undefined };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--port") {
      const value = argv[i + 1];
      const port = Number(value);
      if (!value || !Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Invalid --port value: ${value ?? "(missing)"} — expected an integer between 1 and 65535`);
      }
      args.port = port;
      i += 1;
    } else if (arg === "--host") {
      args.host = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--port=")) {
      args.port = parseStandaloneArgs(["--port", arg.slice("--port=".length)]).port;
    } else if (arg.startsWith("--host=")) {
      args.host = arg.slice("--host=".length);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (!Number.isInteger(args.port)) {
    throw new Error("Missing required --port argument");
  }
  return args;
}

/**
 * Standalone entry used by the payload's custom-server.js: refuses to run
 * outside the desktop shell, bootstraps services, listens, and tears everything
 * down on SIGINT/SIGTERM.
 */
export async function runStandalone(argv = process.argv.slice(2)) {
  if (!isShellLaunchEnv()) {
    console.error(
      "[Orlaya] gateway workload must be launched by the desktop shell (ORLAYA_PANEL_GUARD not injected).",
    );
    console.error("[Orlaya] Use: npm --prefix desktop-tauri run dev");
    process.exit(1);
  }

  let args;
  try {
    args = parseStandaloneArgs(argv);
  } catch (error) {
    console.error(`[Orlaya] refusing to start: ${error.message}`);
    process.exit(1);
  }

  await bootstrapGatewayProcess();

  const server = await createGatewayServer({
    port: args.port,
    host: args.host || "127.0.0.1",
    rootDir: process.cwd(),
  });

  const openSockets = new Set<import("node:net").Socket>();
  server.on("connection", (socket) => {
    openSockets.add(socket as import("node:net").Socket);
    (socket as import("node:net").Socket).on("close", () => openSockets.delete(socket as import("node:net").Socket));
  });

  await new Promise((resolve: (value: unknown) => void, reject) => {
    server.once("error", (error) => reject(error));
    server.listen(args.port, args.host || "127.0.0.1", () => resolve(undefined));
  });

  console.log(`[Orlaya] gateway listening on http://${args.host || "127.0.0.1"}:${args.port}`);
  checkAndAutoSyncPricing();
  const pricingRefresh = setInterval(checkAndAutoSyncPricing, 60 * 60 * 1000);
  pricingRefresh.unref();

  let shuttingDown = false;
  const shutdown = async (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    clearInterval(pricingRefresh);
    console.log(`[Orlaya] ${signal} received — shutting down`);
    const serverClosed = new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
    // Stop idle keep-alive connections while active exchanges finish naturally.
    server.closeIdleConnections?.();
    const forceClose = setTimeout(() => {
      // Upgraded sockets are not covered by closeAllConnections().
      for (const socket of openSockets) socket.destroy();
      server.closeAllConnections?.();
    }, 8000);

    try {
      await serverClosed;
      if (openSockets.size > 0) {
        await new Promise<void>((resolve) => {
          const remaining = [...openSockets];
          let pending = remaining.length;
          const onClose = () => {
            pending -= 1;
            if (pending === 0) resolve();
          };
          for (const socket of remaining) socket.once("close", onClose);
        });
      }
    } finally {
      clearTimeout(forceClose);
    }

    try {
      // Stop background services after exchanges drain and before closing storage.
      const { cleanupAppServices } = await import("./initializeApp.js");
      cleanupAppServices();
    } catch { /* service cleanup is best-effort during shutdown */ }

    try {
      // Close the database after exchanges drain so their final writes can flush.
      const { getAdapterSync } = await import("@/lib/db/driver.js");
      getAdapterSync?.()?.close?.();
    } catch { /* DB close is best-effort during shutdown */ }

    // Background workers may own timers or outbound sockets. They are no
    // longer needed once request draining and persistent-state cleanup finish.
    process.exit(0);
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));

  return server;
}

// Re-exported so tests and the payload entry can exercise the same code path
// the standalone entry uses.
export { isShellLaunchEnv } from "./panelGuard.js";
export { bootstrapGatewayProcess } from "./bootstrap.js";
