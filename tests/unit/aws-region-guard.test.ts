import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// AWS region 会被拼进 hostname（https://oidc.<region>.amazonaws.com 等），
// 形如 "a@169.254.169.254:80/x" 的取值会把请求改投内网，必须校验

const { isAwsRegionAllowed } = await import("../../src/server/nodeUrlGuard.js");

describe("isAwsRegionAllowed", () => {
  it.each(["us-east-1", "ap-southeast-3", "eu-west-2"])(
    "accepts a real region: %s",
    (region) => {
      expect(isAwsRegionAllowed(region)).toBe(true);
    },
  );

  it.each([
    "a@169.254.169.254:80/x",
    "169.254.169.254",
    "us-east-1/../../evil",
    "us east 1",
    "US-EAST-1",
    "",
  ])("rejects a hostile or malformed region: %s", (region) => {
    expect(isAwsRegionAllowed(region)).toBe(false);
  });

  it("rejects non-string values", () => {
    expect(isAwsRegionAllowed(undefined)).toBe(false);
    expect(isAwsRegionAllowed(null)).toBe(false);
    expect(isAwsRegionAllowed(42)).toBe(false);
    expect(isAwsRegionAllowed({})).toBe(false);
  });
});

describe("region interpolation cannot retarget the host", () => {
  it("a hostile region would have resolved to the metadata IP without the guard", () => {
    const hostile = "a@169.254.169.254:80/x";
    const naive = new URL(`https://oidc.${hostile}.amazonaws.com/token`);
    // This documents why the guard exists: unguarded interpolation retargets.
    expect(naive.hostname).toBe("169.254.169.254");

    const guarded = isAwsRegionAllowed(hostile)
      ? hostile
      : "us-east-1";
    const safe = new URL(`https://oidc.${guarded}.amazonaws.com/token`);
    expect(safe.hostname).toBe("oidc.us-east-1.amazonaws.com");
  });
});

// 写入侧：CLIProxyAPI 导入路径的 region 也必须过校验
describe("normalizeKiroExternalIdpAuth validates region", () => {
  const base = {
    access_token: "header.eyJzdWIiOiJ1In0.sig",
    refresh_token: "r",
    client_id: "c",
    scope: "offline_access",
    profile_arn: "arn:aws:codewhisperer:us-east-1:123456789012:profile/ABC",
    token_endpoint: "https://login.microsoftonline.com/t/oauth2/v2.0/token",
  };

  it("falls back to us-east-1 for a hostile region", async () => {
    const { normalizeKiroExternalIdpAuth } = await import(
      "../../engine/shared/kiroExternalIdp.js"
    );
    const result = normalizeKiroExternalIdpAuth({
      ...base,
      region: "a@169.254.169.254:80/x",
    });
    expect((result as any).providerSpecificData.region).toBe("us-east-1");
  });

  it("keeps a valid region", async () => {
    const { normalizeKiroExternalIdpAuth } = await import(
      "../../engine/shared/kiroExternalIdp.js"
    );
    const result = normalizeKiroExternalIdpAuth({ ...base, region: "eu-west-2" });
    expect((result as any).providerSpecificData.region).toBe("eu-west-2");
  });
});
