import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { generateKeyPair, SignJWT, exportJWK } from "jose";

// The relying party always sends a nonce in the authentication request, so every
// ID token must carry exactly that value before a session is minted
// (OpenID Connect Core 1.0, 3.1.3.7 rule 11). jose has no nonce option, so the
// binding has to be enforced by verifyOidcIdToken itself.

vi.mock("@/lib/localDb", () => ({ getSettings: async () => ({}) }));

// Keep the module under test real and only bypass the SSRF guard, so no socket is
// opened and the JWKS response comes from the in-process fetch stub below.
vi.mock("engine/utils/ssrfGuard.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../engine/utils/ssrfGuard.js")>();
  return { ...actual, fetchPublic: (url: string, init?: any) => fetch(url, init) };
});

const ISSUER = "https://idp.example.com";
const JWKS_URI = `${ISSUER}/jwks`;
const AUDIENCE = "orlaya-console";
const EXPECTED_NONCE = "expected-nonce-0001";

const { verifyOidcIdToken } = await import("@/lib/auth/oidc");

let signingKey: Awaited<ReturnType<typeof generateKeyPair>>["privateKey"];
let jwks: { keys: Array<Record<string, unknown>> };

async function mintIdToken(claims: Record<string, unknown>) {
  return new SignJWT({ sub: "user-1", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "unit-test-key" })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(signingKey);
}

function verify(idToken: string, nonce: unknown) {
  return verifyOidcIdToken({ idToken, issuer: ISSUER, audience: AUDIENCE, jwksUri: JWKS_URI, nonce });
}

beforeEach(async () => {
  const pair = await generateKeyPair("RS256");
  signingKey = pair.privateKey;
  const publicJwk = await exportJWK(pair.publicKey);
  jwks = { keys: [{ ...publicJwk, kid: "unit-test-key", use: "sig", alg: "RS256" }] };

  vi.stubGlobal("fetch", async (input: any) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : String(input?.url ?? input);
    if (url !== JWKS_URI) throw new Error(`unexpected fetch: ${url}`);
    return new Response(JSON.stringify(jwks), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("verifyOidcIdToken nonce binding", () => {
  it("accepts an ID token whose nonce equals the expected nonce", async () => {
    const idToken = await mintIdToken({ nonce: EXPECTED_NONCE });
    await expect(verify(idToken, EXPECTED_NONCE)).resolves.toMatchObject({ sub: "user-1" });
  });

  it("rejects an ID token whose nonce differs from the expected nonce", async () => {
    const idToken = await mintIdToken({ nonce: "attacker-chosen-nonce" });
    await expect(verify(idToken, EXPECTED_NONCE)).rejects.toThrow(/nonce/i);
  });

  it("rejects an ID token without a nonce claim", async () => {
    const idToken = await mintIdToken({});
    await expect(verify(idToken, EXPECTED_NONCE)).rejects.toThrow(/nonce/i);
  });

  it("rejects an ID token whose nonce claim is not a string", async () => {
    const idToken = await mintIdToken({ nonce: 123 });
    await expect(verify(idToken, EXPECTED_NONCE)).rejects.toThrow(/nonce/i);
  });

  it("rejects when the expected nonce is missing", async () => {
    const idToken = await mintIdToken({ nonce: EXPECTED_NONCE });
    await expect(verify(idToken, undefined)).rejects.toThrow(/nonce/i);
  });
});
