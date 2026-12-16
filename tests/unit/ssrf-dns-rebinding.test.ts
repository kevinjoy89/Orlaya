// Two SSRF classes are closed here.
//
// 1. A hostname that merely *resolves* to an internal address used to pass the
//    literal-string check, so 127.0.0.1.nip.io (or an attacker's own domain
//    with an A record aimed at the loopback interface) reached the intranet.
//    The guard now resolves the name before it allows the fetch.
//
// 2. The check and the connect were two separate DNS lookups: a 0-TTL server
//    could answer the check with a public address and the connect with a
//    private one. The validated address is now pinned into the connection.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import http from "node:http";

const { lookupMock } = vi.hoisted(() => ({
  lookupMock: vi.fn(async (host: string) => {
    if (host === "internal.attacker.test") return [{ address: "127.0.0.1", family: 4 }];
    return [{ address: "203.0.113.10", family: 4 }];
  }),
}));

vi.mock("node:dns", () => ({
  default: { promises: { lookup: lookupMock } },
  promises: { lookup: lookupMock },
}));

// Remote caller: the node URL guard applies its public-target rules.
vi.mock("@/server/guard.js", () => ({ isLocalRequest: () => false }));

const { isNodeUrlAllowed } = await import("../../src/server/nodeUrlGuard.js");
const { fetchPublic, __test__ } = await import("../../engine/utils/ssrfGuard.js");

describe("node URL guard resolves DNS", () => {
  beforeEach(() => {
    lookupMock.mockClear();
  });

  it("rejects a hostname that resolves to a loopback address", async () => {
    const allowed = await isNodeUrlAllowed(
      new Request("http://gateway.test/api/x"),
      "http://internal.attacker.test/v1"
    );

    expect(allowed).toBe(false);
  });

  it("rejects a literal internal address", async () => {
    const allowed = await isNodeUrlAllowed(
      new Request("http://gateway.test/api/x"),
      "http://169.254.169.254/latest/meta-data"
    );

    expect(allowed).toBe(false);
  });

  it("allows a hostname that resolves to a public address", async () => {
    const allowed = await isNodeUrlAllowed(
      new Request("http://gateway.test/api/x"),
      "https://api.example.com/v1"
    );

    expect(allowed).toBe(true);
  });

  it("allows an empty URL (nothing to fetch)", async () => {
    expect(await isNodeUrlAllowed(new Request("http://gateway.test/api/x"), "")).toBe(true);
  });
});

describe("fetchPublic pins the validated address", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("resolves the hostname once and hands the resolved address to the connection", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    await fetchPublic("https://api.example.com/v1/models");

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const init = fetchSpy.mock.calls[0][1] as any;
    expect(init.redirect).toBe("manual");
    // A dispatcher means the socket is opened against the address that was
    // validated, not against whatever DNS answers a moment later.
    expect(init.dispatcher).toBeDefined();
  });

  it("still refuses a hostname that resolves to an internal address", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    await expect(fetchPublic("http://internal.attacker.test/v1")).rejects.toThrow(/Blocked URL/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("connects to the pinned address while keeping the requested hostname", async () => {
    const server = http.createServer((req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ host: req.headers.host }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
    const port = (server.address() as any).port;

    try {
      const dispatcher = __test__.createPinnedDispatcher([{ address: "127.0.0.1", family: 4 }]);
      const response = await fetch(`http://pinned.test:${port}/probe`, { dispatcher } as any);
      const body = await response.json();

      expect(response.status).toBe(200);
      expect(body.host).toBe(`pinned.test:${port}`);
      await dispatcher.close();
    } finally {
      server.close();
    }
  });
});
