// Action-shaped POSTs (action header / multipart) that match no route
// handler must get a bare 404 at the connection level, desktop-shell mode
// only. Ported from custom-server-page-post.test.ts to the gateway acceptor.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import { connectionGate } from "../../src/server/main.js";
import { Router } from "../../src/server/router.js";

process.env.ORLAYA_PANEL_GUARD = "1";
process.env.ORLAYA_PANEL_GUARD_TOKEN = "page-post-token";

// A tiny route table mirroring the real shape: /api/v1/models exists, /api/v1/files does not.
const router = new Router([
  { pattern: "/api/v1/models", module: { GET: () => new Response("ok") }, methods: ["GET"] },
]);
const hasRoute = (pathname) => router.hasRoute(pathname);

let server: http.Server;
let baseUrl: string;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    if (!connectionGate(req, res, hasRoute)) return;
    res.end("reached-app");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(() => resolve(undefined)));
});

function post(path: string, headers: Record<string, string>) {
  return fetch(baseUrl + path, { method: "POST", headers });
}

describe("stray multipart POST handling", () => {
  it("answers 404 for a multipart POST to a path with no route handler", async () => {
    const res = await post("/api/v1/files", {
      "x-orlaya-client": "orlaya-app",
      "content-type": "multipart/form-data; boundary=x",
    });
    expect(res.status).toBe(404);
    expect(await res.text()).toBe("Not Found");
  });

  it("answers 404 for a multipart POST outside any route", async () => {
    const res = await post("/some/unknown", {
      "x-orlaya-client": "orlaya-app",
      "content-type": "multipart/form-data; boundary=x",
    });
    expect(res.status).toBe(404);
  });

  it("lets a multipart POST to an existing route through the gate", async () => {
    // /api/v1/models exists, so the connection gate must NOT 404 it; the test
    // handler answers 200 to prove the request reached the app layer (the real
    // router would apply its own method handling afterwards).
    const res = await post("/api/v1/models", {
      "x-orlaya-client": "orlaya-app",
      "content-type": "multipart/form-data; boundary=x",
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("reached-app");
  });

  it("ignores JSON POSTs entirely", async () => {
    const res = await post("/api/v1/models", { "x-orlaya-client": "orlaya-app", "content-type": "application/json" });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("reached-app");
  });
});
