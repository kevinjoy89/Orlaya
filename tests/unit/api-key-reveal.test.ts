import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The gateway API key list used to ship every secret to the browser, so any
// script running in the dashboard origin could harvest them — and every page
// that merely listed keys held live credentials in memory. The list now
// carries only a masked form plus a fingerprint; the raw secret is handed out
// by an explicit reveal endpoint, and only for the key the user asked for.
const store = vi.hoisted(() => ({
  keys: [] as any[],
}));

vi.mock("@/lib/localDb", () => ({
  getApiKeys: vi.fn(async () => store.keys),
  getApiKeyById: vi.fn(async (id: string) => store.keys.find((k) => k.id === id) || null),
  createApiKey: vi.fn(async (name: string, machineId: string) => {
    const key = { id: `key-${store.keys.length + 1}`, key: "sk_orlaya_created_secret", name, machineId };
    store.keys.push(key);
    return key;
  }),
  deleteApiKey: vi.fn(async () => true),
  updateApiKey: vi.fn(async (id: string) => store.keys.find((k) => k.id === id)),
}));

const { GET: LIST, POST: CREATE } = await import("../../src/server/routes/api/keys/route.js");
const { GET: GET_ONE } = await import("../../src/server/routes/api/keys/[id]/route.js");
const { GET: REVEAL_ONE } = await import("../../src/server/routes/api/keys/[id]/reveal/route.js");
const { POST: REVEAL_MANY } = await import("../../src/server/routes/api/keys/reveal/route.js");
const panelKeys = await import("../../src/shared/services/apiKeys.js");

const SECRET_A = "sk_orlaya_aaaaaaaaaaaaaaaaaaaa";
const SECRET_B = "sk_orlaya_bbbbbbbbbbbbbbbbbbbb";

beforeEach(() => {
  store.keys = [
    { id: "key-a", key: SECRET_A, name: "Alpha", machineId: "m1", isActive: true, createdAt: "2026-01-01T00:00:00.000Z" },
    { id: "key-b", key: SECRET_B, name: "Beta", machineId: "m1", isActive: false, createdAt: "2026-01-02T00:00:00.000Z" },
  ];
});

describe("gateway key listing", () => {
  it("never ships the secret in the list response", async () => {
    const res = await LIST();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.keys).toHaveLength(2);
    for (const entry of body.keys) {
      expect(entry.key).toBeUndefined();
      expect(JSON.stringify(body)).not.toContain(SECRET_A);
      expect(JSON.stringify(body)).not.toContain(SECRET_B);
    }
  });

  it("marks the list response as no-store", async () => {
    const res = await LIST();
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("ships a masked form and a stable fingerprint", async () => {
    const res = await LIST();
    const body = await res.json();
    const alpha = body.keys.find((k: any) => k.id === "key-a");
    expect(typeof alpha.keyMasked).toBe("string");
    expect(alpha.keyMasked.length).toBeGreaterThan(0);
    expect(alpha.keyMasked).not.toContain(SECRET_A);
    // The fingerprint is a short, non-reversible handle
    expect(alpha.keyFingerprint).toMatch(/^[0-9a-f]{12}$/);
    expect(alpha.keyFingerprint).not.toContain(SECRET_A);
  });

  it("gives two different keys two different fingerprints", async () => {
    const res = await LIST();
    const body = await res.json();
    expect(body.keys[0].keyFingerprint).not.toBe(body.keys[1].keyFingerprint);
  });

  it("masks a single key on its own endpoint as well", async () => {
    const res = await GET_ONE(new Request("http://127.0.0.1:20128/api/keys/key-a"), {
      params: Promise.resolve({ id: "key-a" }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.key.key).toBeUndefined();
    expect(body.key.keyMasked).toBeTruthy();
  });
});

describe("gateway key creation", () => {
  it("returns the secret exactly once, at creation time", async () => {
    const res = await CREATE(
      new Request("http://127.0.0.1:20128/api/keys", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Gamma" }),
      })
    );
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body.key).toBe("sk_orlaya_created_secret");
  });
});

describe("gateway key reveal", () => {
  it("hands out one key's secret on explicit request", async () => {
    const res = await REVEAL_ONE(new Request("http://127.0.0.1:20128/api/keys/key-a/reveal"), {
      params: Promise.resolve({ id: "key-a" }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.key).toBe(SECRET_A);
  });

  it("answers 404 for an unknown key", async () => {
    const res = await REVEAL_ONE(new Request("http://127.0.0.1:20128/api/keys/nope/reveal"), {
      params: Promise.resolve({ id: "nope" }),
    });
    expect(res.status).toBe(404);
  });

  it("hands out only the requested keys in a batch reveal", async () => {
    const res = await REVEAL_MANY(
      new Request("http://127.0.0.1:20128/api/keys/reveal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: ["key-a", "key-b"] }),
      })
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = await res.json();
    expect(body.keys).toHaveLength(2);
    expect(body.keys.map((k: any) => k.key).sort()).toEqual([SECRET_A, SECRET_B].sort());
  });

  it("skips unknown ids instead of failing the whole batch", async () => {
    const res = await REVEAL_MANY(
      new Request("http://127.0.0.1:20128/api/keys/reveal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids: ["key-a", "missing"] }),
      })
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.keys).toHaveLength(1);
    expect(body.keys[0].id).toBe("key-a");
  });

  it("requires an id list", async () => {
    const res = await REVEAL_MANY(
      new Request("http://127.0.0.1:20128/api/keys/reveal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      })
    );
    expect(res.status).toBe(400);
  });

  it("caps the batch size", async () => {
    const ids = Array.from({ length: 51 }, (_, i) => `key-${i}`);
    const res = await REVEAL_MANY(
      new Request("http://127.0.0.1:20128/api/keys/reveal", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ids }),
      })
    );
    expect(res.status).toBe(400);
  });
});

describe("panel key service", () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    panelKeys.clearRevealedApiKeys();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    panelKeys.clearRevealedApiKeys();
  });

  it("reads the masked list without asking for a secret", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ keys: [{ id: "key-a", keyMasked: "sk_orl****aaaaa" }] }), {
        headers: { "content-type": "application/json" },
      })
    );
    globalThis.fetch = fetchMock as any;

    const list = await panelKeys.fetchApiKeyList();
    expect(list).toHaveLength(1);
    expect(list[0].keyMasked).toBe("sk_orl****aaaaa");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0][0])).toContain("/api/keys");
  });

  it("fetches a secret once and caches it", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ key: SECRET_A }), {
        headers: { "content-type": "application/json" },
      })
    );
    globalThis.fetch = fetchMock as any;

    expect(await panelKeys.revealApiKeySecret("key-a")).toBe(SECRET_A);
    expect(await panelKeys.revealApiKeySecret("key-a")).toBe(SECRET_A);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("reuses the cached secret for a batch reveal", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ key: SECRET_A }), {
        headers: { "content-type": "application/json" },
      })
    );
    globalThis.fetch = fetchMock as any;

    await panelKeys.revealApiKeySecret("key-a");
    const secrets = await panelKeys.revealApiKeySecrets(["key-a"]);
    expect(secrets["key-a"]).toBe(SECRET_A);
    // The cached key is not fetched again
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("falls back to the local mask when the record carries none", () => {
    expect(panelKeys.displayMaskedKey({ key: "sk_orlaya_abcdefghij" })).toBe("sk_or****fghij");
    expect(panelKeys.displayMaskedKey({ keyMasked: "server-side" })).toBe("server-side");
    expect(panelKeys.displayMaskedKey(null)).toBe("");
  });
});
