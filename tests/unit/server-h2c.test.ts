/// <reference types="node" />
// h2c compatibility for JBR clients: the gateway must replay an upgraded
// h2c request through the same pipeline and answer with HTTP/1.1. Ported from
// the custom-server-h2c regression to the explicit gateway server.
import { test } from "vitest";
import assert from "node:assert/strict";
import net from "node:net";
import { createGatewayServer } from "../../src/server/main.js";

/**
 * Send a raw HTTP/1.1 request and collect the response until the connection
 * closes.
 */
function rawRequest(port: number, headerLines: string[], timeoutMs = 3000) {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    const socket = net.createConnection({ host: "127.0.0.1", port }, () => {
      socket.write([...headerLines, "", ""].join("\r\n"));
    });
    socket.setTimeout(timeoutMs, () => {
      socket.destroy();
      reject(new Error("raw request timed out"));
    });
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("close", () => resolve(Buffer.concat(chunks).toString("utf8")));
    socket.on("error", reject);
  });
}

test("downgrades an h2c upgrade to an HTTP/1.1 response", async () => {
  process.env.ORLAYA_PANEL_GUARD = "";
  const server = await createGatewayServer({ port: 0 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const port = (server.address() as { port: number }).port;
  try {
    const response = await rawRequest(port, [
      "GET /api/health HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Connection: Upgrade, HTTP2-Settings",
      "Upgrade: h2c",
      "HTTP2-Settings: AAEAAEAAAAIAAAAAAAMAAAAAAAQBAAAAAAUAAEAAAAYABgAA",
      "Content-Length: 0",
    ]);
    assert.match(response, /^HTTP\/1\.1 200 OK\r\n/);
    assert.match(response, /application\/json/);
    assert.match(response, /"ok":true/);
  } finally {
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  }
});

test("answers a plain HTTP/1.1 request on the same server", async () => {
  process.env.ORLAYA_PANEL_GUARD = "";
  const server = await createGatewayServer({ port: 0 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const port = (server.address() as { port: number }).port;
  try {
    const response = await rawRequest(port, [
      "GET /api/health HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Connection: close",
    ]);
    assert.match(response, /^HTTP\/1\.1 200 OK\r\n/);
    assert.match(response, /"ok":true/);
  } finally {
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  }
});

// The h2c upgrade buffers the whole body in memory, so an oversized
// content-length must be refused instead of allocated. Normal HTTP/1.1
// requests stream from the socket and are unaffected.
test("refuses an h2c upgrade whose content-length exceeds the buffer bound", async () => {
  process.env.ORLAYA_PANEL_GUARD = "";
  const server = await createGatewayServer({ port: 0 });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const port = (server.address() as { port: number }).port;
  try {
    const response = await rawRequest(port, [
      "POST /api/health HTTP/1.1",
      `Host: 127.0.0.1:${port}`,
      "Connection: Upgrade, HTTP2-Settings",
      "Upgrade: h2c",
      "HTTP2-Settings: AAEAAEAAAAIAAAAAAAMAAAAAAAQBAAAAAAUAAEAAAAYABgAA",
      "Content-Length: 999999999",
    ]);
    // The socket is destroyed before any HTTP/1.1 response is written.
    assert.doesNotMatch(response, /^HTTP\/1\.1 200 OK/);
  } finally {
    await new Promise((resolve) => server.close(() => resolve(undefined)));
  }
});
