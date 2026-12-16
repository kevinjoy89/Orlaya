// The SAML ACS endpoint is public: it is reachable without a session, so the
// only thing binding an assertion to the login attempt this browser started is
// the request id kept in the saml_state cookie.
//
// validateSamlResponse() used to compare InResponseTo only when that request
// id was present, so a missing state cookie silently disabled the check: a
// captured assertion could be replayed, and an assertion for an attacker's
// identity could be planted in the victim's browser (login CSRF). A missing
// state cookie must fail closed.
import { describe, it, expect, beforeAll } from "vitest";
import forge from "node-forge";
import { SignedXml } from "xml-crypto";
import { validateSamlResponse } from "../../src/lib/auth/saml.js";

describe("SAML ACS replay protection", () => {
  const settings = { samlCert: "dummy-cert" };
  const assertion = Buffer.from('<Response InResponseTo="req-123"></Response>').toString("base64");

  it("rejects an assertion when the request state cookie is missing", async () => {
    await expect(
      validateSamlResponse(null, { SAMLResponse: assertion }, "", settings)
    ).rejects.toThrow(/Missing SAML request state/);
  });

  it("rejects an assertion when the request state is undefined", async () => {
    await expect(
      validateSamlResponse(null, { SAMLResponse: assertion }, undefined, settings)
    ).rejects.toThrow(/Missing SAML request state/);
  });

  it("still rejects an assertion whose InResponseTo does not match", async () => {
    const other = Buffer.from('<Response InResponseTo="other-id"></Response>').toString("base64");
    await expect(
      validateSamlResponse(null, { SAMLResponse: other }, "req-123", settings)
    ).rejects.toThrow(/InResponseTo mismatch/);
  });

  it("still rejects an assertion without an InResponseTo attribute", async () => {
    const bare = Buffer.from('<Response ID="123"></Response>').toString("base64");
    await expect(
      validateSamlResponse(null, { SAMLResponse: bare }, "req-123", settings)
    ).rejects.toThrow(/InResponseTo mismatch/);
  });

  it("reports the missing certificate before the state check", async () => {
    await expect(
      validateSamlResponse(null, { SAMLResponse: assertion }, "", {})
    ).rejects.toThrow(/Certificate/);
  });
});

// The raw-text check above can only reject: text outside the signed element
// used to satisfy the match — a comment ahead of the root element naming the
// fresh request id — so a captured response passed for a fresh login attempt.
// The binding itself is enforced on the parsed and signature-checked document
describe("SAML ACS replay binding on a signed response", () => {
  const SP_ISSUER = "urn:orlaya:sp";
  const ACS = "https://orlaya.example/api/auth/saml/acs";
  const IDP = "https://idp.example.com";
  const ORIGINAL_REQUEST = "_req_original_7f3a";
  const FRESH_REQUEST = "_req_fresh_9c1d";

  const ENVELOPED = "http://www.w3.org/2000/09/xmldsig#enveloped-signature";
  const EXC_C14N = "http://www.w3.org/2001/10/xml-exc-c14n#";
  const SHA256 = "http://www.w3.org/2001/04/xmlenc#sha256";
  const RSA_SHA256 = "http://www.w3.org/2001/04/xmldsig-more#rsa-sha256";

  let keyPem: string;
  let settings: Record<string, string>;

  const stamp = (offsetMs: number) =>
    new Date(Date.now() + offsetMs).toISOString().replace(/\.\d{3}Z$/, "Z");

  // Signs the way an identity provider does: an enveloped signature placed
  // right after the Issuer of the element it covers
  function sign(xml: string, elementXpath: string, issuerXpath: string) {
    const sig = new SignedXml();
    sig.signatureAlgorithm = RSA_SHA256;
    sig.addReference({ xpath: elementXpath, transforms: [ENVELOPED, EXC_C14N], digestAlgorithm: SHA256 });
    sig.privateKey = keyPem;
    sig.publicCert = settings.samlCert;
    sig.canonicalizationAlgorithm = EXC_C14N;
    sig.computeSignature(xml, { location: { reference: issuerXpath, action: "after" } });
    return sig.getSignedXml();
  }

  function buildSignedResponse(requestId: string, audience = SP_ISSUER) {
    const now = stamp(0);
    const notOnOrAfter = stamp(10 * 60 * 1000);
    const assertion = `
<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_assertion_1" IssueInstant="${now}" Version="2.0">
<saml:Issuer>${IDP}</saml:Issuer>
<saml:Subject>
<saml:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress">admin@example.com</saml:NameID>
<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">
<saml:SubjectConfirmationData InResponseTo="${requestId}" NotOnOrAfter="${notOnOrAfter}" Recipient="${ACS}"/>
</saml:SubjectConfirmation>
</saml:Subject>
<saml:Conditions NotBefore="${stamp(-60 * 1000)}" NotOnOrAfter="${notOnOrAfter}">
<saml:AudienceRestriction><saml:Audience>${audience}</saml:Audience></saml:AudienceRestriction>
</saml:Conditions>
<saml:AuthnStatement AuthnInstant="${now}" SessionIndex="_session_1">
<saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext>
</saml:AuthnStatement>
</saml:Assertion>`;
    const signedAssertion = sign(
      assertion,
      "/*[local-name()='Assertion']",
      "/*[local-name()='Assertion']/*[local-name()='Issuer']"
    );
    const response = `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="_response_1" Version="2.0" IssueInstant="${now}" Destination="${ACS}" InResponseTo="${requestId}"><saml:Issuer>${IDP}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"/></samlp:Status>${signedAssertion}</samlp:Response>`;
    return sign(
      response,
      "/*[local-name()='Response']",
      "/*[local-name()='Response']/*[local-name()='Issuer']"
    );
  }

  const validate = (xml: string, expectedRequestId: string) =>
    validateSamlResponse(
      null,
      { SAMLResponse: Buffer.from(xml, "utf8").toString("base64") },
      expectedRequestId,
      settings
    );

  beforeAll(() => {
    // A throwaway identity provider: the key never leaves this test run
    const keys = forge.pki.rsa.generateKeyPair(2048);
    const certificate = forge.pki.createCertificate();
    certificate.publicKey = keys.publicKey;
    certificate.serialNumber = "01";
    certificate.validity.notBefore = new Date(Date.now() - 60 * 1000);
    certificate.validity.notAfter = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const name = [{ name: "commonName", value: "saml-test-idp" }];
    certificate.setSubject(name);
    certificate.setIssuer(name);
    certificate.sign(keys.privateKey, forge.md.sha256.create());
    keyPem = forge.pki.privateKeyToPem(keys.privateKey);
    settings = {
      samlEntryPoint: `${IDP}/sso`,
      samlCert: forge.pki.certificateToPem(certificate),
      samlIssuer: SP_ISSUER,
      baseUrl: "https://orlaya.example",
    };
  });

  it("accepts the response issued for the login attempt", async () => {
    await expect(validate(buildSignedResponse(ORIGINAL_REQUEST), ORIGINAL_REQUEST)).resolves.toMatchObject({
      nameID: "admin@example.com",
    });
  });

  it("rejects that response for a fresh login attempt", async () => {
    await expect(validate(buildSignedResponse(ORIGINAL_REQUEST), FRESH_REQUEST)).rejects.toThrow(
      /InResponseTo mismatch/
    );
  });

  it("rejects it just the same when a comment ahead of the root names the fresh id", async () => {
    const xml = buildSignedResponse(ORIGINAL_REQUEST).replace(
      "<samlp:Response",
      `<!-- InResponseTo="${FRESH_REQUEST}" -->\n<samlp:Response`
    );

    await expect(validate(xml, FRESH_REQUEST)).rejects.toThrow(/InResponseTo mismatch/);
  });

  it("rejects an assertion minted for another service", async () => {
    await expect(
      validate(buildSignedResponse(ORIGINAL_REQUEST, "https://other-app.example/sp"), ORIGINAL_REQUEST)
    ).rejects.toThrow(/audience mismatch/);
  });

  it("rejects a response that was edited after signing", async () => {
    const tampered = buildSignedResponse(ORIGINAL_REQUEST).replace("admin@example.com", "attacker@example.com");

    await expect(validate(tampered, ORIGINAL_REQUEST)).rejects.toThrow();
  });

  it("accepts a validly signed response even when a leading comment mentions another InResponseTo", async () => {
    const xml = buildSignedResponse(ORIGINAL_REQUEST).replace(
      "<samlp:Response",
      `<!-- InResponseTo="${FRESH_REQUEST}" -->\n<samlp:Response`
    );

    await expect(validate(xml, ORIGINAL_REQUEST)).resolves.toMatchObject({
      nameID: "admin@example.com",
    });
  });
});
