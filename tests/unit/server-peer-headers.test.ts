// The gateway acceptor is what makes x-9r-real-ip trustworthy: the peer proof
// must survive only when stamped here, never when supplied by a client. These
// tests boot a real node:http server that uses the same connection gate and
// header stamping the gateway entry uses (src/server/main.ts exports).
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import http from "node:http";
import { stampPeerHeaders, connectionGate } from "../../src/server/main.js";
import { __test__ as requestDetails } from "@/lib/db/repos/requestDetailsRepo.js";

process.env.NINEROUTER_PEER_TOKEN = process.env.NINEROUTER_PEER_TOKEN || "test-peer-token-fixture-48chars-aaaaaaaaaaaa";

let server: http.Server;
let baseUrl: string;
let seenHeaders: Record<string, string | string[] | undefined>;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const hasRoute = () => false;
    if (!connectionGate(req, res, hasRoute)) return;
    stampPeerHeaders(req);
    seenHeaders = req.headers;
    res.end("ok");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(() => resolve(undefined)));
});

async function get(headers = {}) {
  seenHeaders = undefined;
  await fetch(baseUrl, { headers });
  return seenHeaders!;
}

describe("gateway peer header sanitizing", () => {
  it("replaces a client-supplied x-9r-real-ip with the socket address", async () => {
    const headers = await get({ "x-9r-real-ip": "203.0.113.55" });

    expect(headers["x-9r-real-ip"]).toMatch(/^(::ffff:)?127\.0\.0\.1$/);
  });

  it("stamps the trust token so downstream can tell the acceptor ran", async () => {
    const headers = await get();

    expect(headers["x-9r-peer-token"]).toBe(process.env.NINEROUTER_PEER_TOKEN);
  });

  it("drops a client-supplied peer trust token", async () => {
    const headers = await get({ "x-9r-peer-token": "forged-token" });

    expect(headers["x-9r-peer-token"]).toBe(process.env.NINEROUTER_PEER_TOKEN);
    expect(headers["x-9r-peer-token"]).not.toBe("forged-token");
  });

  it("drops a client-supplied x-9r-via-proxy marker", async () => {
    const headers = await get({ "x-9r-via-proxy": "1" });

    expect(headers["x-9r-via-proxy"]).toBeUndefined();
  });

  it("marks via-proxy and adopts the forwarded IP for a loopback proxy hop", async () => {
    const headers = await get({ "x-forwarded-for": "203.0.113.9, 10.0.0.1" });

    expect(headers["x-9r-via-proxy"]).toBe("1");
    expect(headers["x-9r-real-ip"]).toBe("203.0.113.9");
    expect(headers["x-forwarded-for"]).toBeUndefined();
  });

  // The chat handler snapshots every client header into the request detail.
  // Anything that grants access must not survive into a record the dashboard
  // renders and cloud sync uploads.
  it("keeps the peer token out of persisted request details", () => {
    const sanitized = requestDetails.sanitizeHeaders({
      "x-9r-peer-token": "secret",
      "x-orlaya-cli-token": "secret",
      "authorization": "Bearer sk-x",
      "x-9r-real-ip": "127.0.0.1",
    });

    expect(sanitized["x-9r-peer-token"]).toBeUndefined();
    expect(sanitized["x-orlaya-cli-token"]).toBeUndefined();
    expect(sanitized["authorization"]).toBeUndefined();
    expect(sanitized["x-9r-real-ip"]).toBe("127.0.0.1");
  });
});

// getPublicOrigin() 用这两个头拼 OIDC 的 redirect_uri。与 x-forwarded-for 同理，
// 只有 loopback 反向代理才可信；直连客户端伪造它们会把回调导向自己的域名。
describe("forwarded host/proto trust", () => {
  it("keeps them when the TCP peer is a loopback proxy", async () => {
    const headers = await get({
      "x-forwarded-host": "router.example.com",
      "x-forwarded-proto": "https",
    });

    expect(headers["x-forwarded-host"]).toBe("router.example.com");
    expect(headers["x-forwarded-proto"]).toBe("https");
  });

  it("drops them when the TCP peer is not loopback", async () => {
    // 直接调用 stampPeerHeaders 并伪造一个非 loopback socket，
    // 比在真实网卡上起监听更确定
    const req: any = {
      socket: { remoteAddress: "203.0.113.77" },
      headers: {
        "x-forwarded-host": "evil.example.com",
        "x-forwarded-proto": "https",
        "x-forwarded-for": "203.0.113.77",
      },
    };

    stampPeerHeaders(req);

    expect(req.headers["x-forwarded-host"]).toBeUndefined();
    expect(req.headers["x-forwarded-proto"]).toBeUndefined();
    expect(req.headers["x-9r-real-ip"]).toBe("203.0.113.77");
  });
});
