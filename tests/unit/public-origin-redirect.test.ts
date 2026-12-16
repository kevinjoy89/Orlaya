import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The public origin decides where a redirect points and which redirect_uri is
// handed to the identity provider. The gateway listens on the loopback
// interface, so "the peer is a loopback proxy" cannot be used to decide
// whether x-forwarded-host is trustworthy: any local client, and any page a
// browser loads, can set that header.
vi.mock("@/lib/localDb", () => ({
  getSettings: vi.fn(async () => ({})),
}));

const { getPublicOrigin } = await import("../../src/lib/auth/oidc.js");
const { getSamlBaseUrl } = await import("../../src/lib/auth/saml.js");

function requestWith(headers: Record<string, string>) {
  return new Request("http://127.0.0.1:20128/api/auth/oidc/start", { headers });
}

describe("public origin resolution", () => {
  beforeEach(() => {
    delete process.env.BASE_URL;
    delete process.env.ORLAYA_TRUST_FORWARDED_HOST;
  });

  afterEach(() => {
    delete process.env.BASE_URL;
    delete process.env.ORLAYA_TRUST_FORWARDED_HOST;
  });

  it("ignores a forged x-forwarded-host", () => {
    const origin = getPublicOrigin(
      requestWith({ host: "127.0.0.1:20128", "x-forwarded-host": "evil.example" })
    );
    expect(origin).toBe("http://127.0.0.1:20128");
    expect(origin).not.toContain("evil.example");
  });

  it("ignores a forged x-forwarded-proto", () => {
    const origin = getPublicOrigin(
      requestWith({ host: "127.0.0.1:20128", "x-forwarded-proto": "https" })
    );
    expect(origin).toBe("http://127.0.0.1:20128");
  });

  it("prefers an operator-configured base url", () => {
    process.env.BASE_URL = "https://orlaya.example.com/";
    const origin = getPublicOrigin(
      requestWith({ host: "127.0.0.1:20128", "x-forwarded-host": "evil.example" })
    );
    expect(origin).toBe("https://orlaya.example.com");
  });

  it("honours the forwarded headers when the deployment opts in", () => {
    process.env.ORLAYA_TRUST_FORWARDED_HOST = "1";
    const origin = getPublicOrigin(
      requestWith({ host: "127.0.0.1:20128", "x-forwarded-host": "orlaya.example.com", "x-forwarded-proto": "https" })
    );
    expect(origin).toBe("https://orlaya.example.com");
  });

  it("keeps the saml base url free of forged forwarded headers", () => {
    const base = getSamlBaseUrl(
      requestWith({ host: "127.0.0.1:20128", "x-forwarded-host": "evil.example" }),
      {}
    );
    expect(base).toBe("http://127.0.0.1:20128");
    expect(base).not.toContain("evil.example");
  });

  it("still honours settings.baseUrl for saml", () => {
    const base = getSamlBaseUrl(
      requestWith({ host: "127.0.0.1:20128", "x-forwarded-host": "evil.example" }),
      { baseUrl: "https://saml.example.com/" }
    );
    expect(base).toBe("https://saml.example.com");
  });
});
