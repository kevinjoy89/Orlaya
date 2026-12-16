// Node HTTP <-> Web API bridge.
//
// The gateway speaks Web Request/Response everywhere (route handlers, guard,
// engine executors all take fetch primitives). This module converts
// node:http traffic without buffering or loss:
//   - request bodies stream (no size ceiling beyond memory),
//   - a premature response close aborts the request signal, which propagates
//     into upstream fetches through request.signal,
//   - response bodies stream with backpressure; a client disconnect cancels
//     the response reader, which propagates into the handler's stream
//     (upstream SSE connections included),
//   - multiple Set-Cookie values survive, and cookies mutated through
//     requestCookies() are appended,
//   - HEAD responses keep GET headers but never write a body.
import { runWithRequestState, CookieJar, RequestState } from "./context.js";
import { once } from "node:events";

export interface BridgeRequest {
  request: Request;
  /** Per-request state installed for the AsyncLocalStorage zone. */
  state: RequestState;
}

/**
 * Build a Web Request (and per-request state zone) from an IncomingMessage.
 * `defaultPort` is only used when the client sent no Host header.
 */
export function buildBridgeRequest(nodeReq, defaultPort, signal: AbortSignal): BridgeRequest {
  const host = nodeReq.headers.host || `127.0.0.1:${defaultPort}`;
  const url = `http://${host}${nodeReq.url || "/"}`;
  const headers = new Headers();
  for (const [name, value] of Object.entries(nodeReq.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) {
      if (name === "set-cookie") for (const v of value) headers.append("set-cookie", String(v));
      else headers.set(name, value.map(String).join(", "));
    } else {
      headers.set(name, String(value));
    }
  }

  const method = (nodeReq.method || "GET").toUpperCase();
  const bodyless = method === "GET" || method === "HEAD";
  const hasBody = !bodyless && !(Number(nodeReq.headers["content-length"] ?? 0) === 0 && !nodeReq.headers["transfer-encoding"]);
  const request = new Request(url, {
    method,
    headers,
    // Stream the body straight from the socket (duplex required for streaming).
    body: hasBody ? nodeReq : undefined,
    ...(hasBody ? { duplex: "half" } : {}),
    signal,
  });

  const state = {
    headers,
    cookies: new CookieJar(nodeReq.headers.cookie || ""),
    peerAddress: nodeReq.headers["x-9r-real-ip"] || nodeReq.socket?.remoteAddress || "",
    viaProxy: nodeReq.headers["x-9r-via-proxy"] === "1",
    requestId: 0,
  };

  return { request, state };
}

/**
 * Write a Web Response onto a ServerResponse. Resolves once the response has
 * been fully handed to the socket (body streamed or skipped for HEAD).
 */
export async function sendBridgeResponse(
  nodeRes: import("node:http").ServerResponse,
  webResponse,
  { isHead = false, extraCookies = [], signal }: { isHead?: boolean; extraCookies?: string[]; signal: AbortSignal },
) {
  const debug = process.env.ORLAYA_DEBUG_BRIDGE === "1";
  if (debug) console.log(`[bridge] send start status=${webResponse.status} type=${webResponse.headers.get("content-type")} hasBody=${Boolean(webResponse.body)}`);
  const response = webResponse;
  const headers = new Headers(response.headers);
  // HEAD never carries a body: drop the length hint so the wire matches the
  // baseline (chunked or absent rather than a stale GET length).
  if (isHead) headers.delete("content-length");

  // Cookies written through requestCookies() arrive as extraCookies; any
  // Set-Cookie already on the response is preserved in order.
  const allSetCookies = [
    ...(response.headers.getSetCookie?.() ?? []),
    ...extraCookies,
  ];

  if (signal.aborted || nodeRes.destroyed) {
    try {
      await response.body?.cancel();
    } catch {}
    return;
  }

  nodeRes.statusCode = response.status;
  if (response.statusText) nodeRes.statusMessage = response.statusText;

  for (const [name, value] of headers.entries()) {
    if (name === "set-cookie") continue;
    nodeRes.setHeader(name, value);
  }
  for (const cookie of allSetCookies) nodeRes.appendHeader("Set-Cookie", cookie);

  // A null body means no body at all (204/304 or explicitly null).
  if (!response.body || isHead) {
    nodeRes.end();
    return;
  }

  const reader = response.body.getReader();
  const onAbort = () => {
    reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", onAbort, { once: true });
  if (signal.aborted) onAbort();

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (debug) console.log(`[bridge] chunk done=${done} bytes=${value?.length ?? 0}`);
      if (done || signal.aborted) break;
      if (!nodeRes.write(Buffer.from(value))) {
        await once(nodeRes, "drain", { signal });
        if (signal.aborted || nodeRes.destroyed) break;
      }
    }
    if (!nodeRes.destroyed) nodeRes.end();
    if (debug) console.log("[bridge] send complete");
  } catch (error) {
    // Handler stream failed (upstream aborted, cancelled, or errored). Close
    // the socket the way a truncated stream would.
    if (!nodeRes.destroyed) nodeRes.destroy();
    if (!signal.aborted && !(error instanceof Error && /abort/i.test(error.message))) {
      console.error("[gateway] response stream failed:", error?.message || error);
    }
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

/**
 * Handle one node:http exchange through the application dispatch function:
 * builds the Web request inside a per-request zone, applies the response to
 * the socket. Head requests are flagged so no body is written.
 */
export async function handleExchange(nodeReq, nodeRes, dispatch, defaultPort) {
  const controller = new AbortController();
  const onResponseClose = () => {
    if (!nodeRes.writableFinished && !controller.signal.aborted) {
      controller.abort(new Error("client connection closed"));
    }
  };
  nodeRes.once("close", onResponseClose);
  try {
    if (nodeRes.destroyed) {
      onResponseClose();
      return;
    }

    const { request, state } = buildBridgeRequest(nodeReq, defaultPort, controller.signal);
    const isHead = (nodeReq.method || "").toUpperCase() === "HEAD";
    await runWithRequestState(state, async () => {
      try {
        const response = await dispatch(request);
        // Cookie writes recorded through requestCookies() (login, logout,
        // OIDC/SAML flows) ride on the request-state jar.
        await sendBridgeResponse(nodeRes, response, {
          isHead,
          extraCookies: state.cookies.setCookieValues,
          signal: controller.signal,
        });
      } catch (error) {
        console.error("[gateway] dispatch failed:", error?.stack || error);
        if (!nodeRes.destroyed && !nodeRes.headersSent) {
          const body = JSON.stringify({ error: "Internal Server Error" });
          nodeRes.statusCode = 500;
          nodeRes.setHeader("content-type", "application/json;charset=utf-8");
          nodeRes.end(body);
        } else if (!nodeRes.destroyed) {
          nodeRes.destroy();
        }
      }
    });
  } finally {
    nodeRes.off("close", onResponseClose);
  }
}
