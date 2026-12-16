// Regression: server-side fetches of caller-supplied URLs must survive the full
// SSRF stack, not only the literal-host check.
//
// The gateway fetches URLs on the caller's behalf (e.g. the suggested-models
// catalogue route takes the target straight from the query string). The literal
// check in assertPublicUrl() cannot see a hostname that merely *resolves* to an
// internal address, and a bare fetch() follows 30x redirects without
// re-validating the hop. Both are closed by assertPublicUrlResolved() /
// fetchPublic(), so the route has to use them.
//
// The DNS stub models an attacker-controlled domain (or wildcard DNS such as
// nip.io) pointed at an internal target: the name looks public, the address is
// not.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { lookupMock } = vi.hoisted(() => ({
  lookupMock: vi.fn(async (host: string) => {
    if (host === "internal.attacker.test") {
      return [{ address: "127.0.0.1", family: 4 }];
    }
    return [{ address: "203.0.113.10", family: 4 }];
  }),
}));

vi.mock("node:dns", () => ({
  default: { promises: { lookup: lookupMock } },
  promises: { lookup: lookupMock },
}));

// Remote caller: the guard must apply its public-target rules.
const { localFlag } = vi.hoisted(() => ({ localFlag: { value: false } }));
vi.mock("@/server/guard.js", () => ({ isLocalRequest: () => localFlag.value }));

const { GET } = await import("../../src/server/routes/api/providers/suggested-models/route.js");
const { fetchPublic } = await import("../../engine/utils/ssrfGuard.js");

const INTERNAL_URL = "http://internal.attacker.test/catalog";

function callRoute(url: string, type = "openai") {
  return GET(
    new Request(`http://gateway.test/api/providers/suggested-models?url=${encodeURIComponent(url)}&type=${type}`)
  );
}

describe("suggested-models SSRF guard", () => {
  beforeEach(() => {
    localFlag.value = false;
    lookupMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("does not fetch a hostname that resolves to an internal address", async () => {
    const fetchSpy = vi.fn(async () =>
      new Response(JSON.stringify({ data: [{ id: "internal-secret", name: "internal" }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      })
    );
    vi.stubGlobal("fetch", fetchSpy);

    const res = await callRoute(INTERNAL_URL);

    expect(fetchSpy).not.toHaveBeenCalled();
    const body = await res.text();
    expect(body).not.toContain("internal-secret");
  });

  it("still rejects literal internal targets", async () => {
    const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    const res = await callRoute("http://169.254.169.254/latest/meta-data");

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(res.status).toBe(400);
  });
});

describe("fetchPublic redirect handling", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("re-validates every redirect hop instead of following it blindly", async () => {
    const seen: string[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: any) => {
      seen.push(String(url));
      expect(init?.redirect).toBe("manual");
      return new Response(null, {
        status: 302,
        headers: { location: "http://127.0.0.1:9/internal/secret" },
      });
    }));

    await expect(fetchPublic("http://public.example.test/redirect")).rejects.toThrow(/Blocked URL/);
    expect(seen).toEqual(["http://public.example.test/redirect"]);
  });
});
