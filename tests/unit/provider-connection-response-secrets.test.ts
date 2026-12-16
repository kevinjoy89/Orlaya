import { describe, it, expect } from "vitest";

// The provider connection serializer used to strip only the four top-level
// credential columns, so every credential parked inside providerSpecificData
// by an OAuth provider travelled back to the browser with the connection list.
import { toProviderConnectionResponse } from "../../src/lib/providerConnectionResponse.js";

const SECRET_VALUES = {
  accessToken: "NESTED_ACCESS_TOKEN",
  refreshToken: "NESTED_REFRESH_TOKEN",
  idToken: "NESTED_ID_TOKEN",
  apiKey: "NESTED_API_KEY",
  clientSecret: "NESTED_CLIENT_SECRET",
  copilotToken: "NESTED_COPILOT_TOKEN",
  mimoPassToken: "NESTED_MIMO_PASS_TOKEN",
  oauthAccessToken: "NESTED_OAUTH_ACCESS_TOKEN",
  sessionToken: "NESTED_SESSION_TOKEN",
  zcodeJwtToken: "NESTED_ZCODE_JWT",
  zaiBusinessToken: "NESTED_ZAI_BUSINESS_TOKEN",
  zaiRefreshToken: "NESTED_ZAI_REFRESH_TOKEN",
};

function buildConnection(extra = {}) {
  return {
    id: "conn-1",
    provider: "sharellm",
    authType: "oauth",
    name: "conn",
    apiKey: "TOP_LEVEL_API_KEY",
    accessToken: "TOP_LEVEL_ACCESS_TOKEN",
    refreshToken: "TOP_LEVEL_REFRESH_TOKEN",
    idToken: "TOP_LEVEL_ID_TOKEN",
    providerSpecificData: {
      ...SECRET_VALUES,
      baseUrl: "https://node.example.com/v1",
      region: "us-east-1",
      accessKeyId: "AKIAEXAMPLE",
      organization: "org-1",
      accountId: "acct-1",
      copilotTokenExpiresAt: 1700000000,
      ...extra,
    },
  };
}

describe("toProviderConnectionResponse", () => {
  it("never returns top-level credentials", () => {
    const out = toProviderConnectionResponse(buildConnection());
    const blob = JSON.stringify(out);
    for (const value of ["TOP_LEVEL_API_KEY", "TOP_LEVEL_ACCESS_TOKEN", "TOP_LEVEL_REFRESH_TOKEN", "TOP_LEVEL_ID_TOKEN"]) {
      expect(blob, value).not.toContain(value);
    }
  });

  it("never returns credentials nested in providerSpecificData", () => {
    const out = toProviderConnectionResponse(buildConnection());
    const blob = JSON.stringify(out);
    for (const value of Object.values(SECRET_VALUES)) {
      expect(blob, value).not.toContain(value);
    }
  });

  it("keeps the non-secret providerSpecificData the panel needs", () => {
    const out = toProviderConnectionResponse(buildConnection());
    const psd = out.providerSpecificData as Record<string, unknown>;
    expect(psd.baseUrl).toBe("https://node.example.com/v1");
    expect(psd.region).toBe("us-east-1");
    expect(psd.accessKeyId).toBe("AKIAEXAMPLE");
    expect(psd.organization).toBe("org-1");
    expect(psd.accountId).toBe("acct-1");
    // Expiry bookkeeping is not a secret and must survive the filter
    expect(psd.copilotTokenExpiresAt).toBe(1700000000);
  });

  it("strips a credential field that is not on the known list", () => {
    const out = toProviderConnectionResponse(buildConnection({ someFutureToken: "FUTURE_SECRET" }));
    expect(JSON.stringify(out)).not.toContain("FUTURE_SECRET");
  });
});
