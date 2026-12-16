import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";

vi.mock("../../engine/utils/proxyFetch.js", () => ({
  default: vi.fn(),
  proxyAwareFetch: vi.fn(),
}));

describe("xai/token-refresh wrapper", () => {
  let fetchMock;

  beforeEach(() => {
    vi.resetModules();
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("refreshXaiToken module loads without throwing", async () => {
    // Just verify the file imports cleanly. The actual wrapper is internal.
    const mod = await import("../../engine/services/tokenRefresh.js");
    expect(typeof mod.refreshTokenByProvider).toBe("function");
    expect(typeof mod.formatProviderCredentials).toBe("function");
  });

  it("formatProviderCredentials returns Bearer-shape for xai", async () => {
    const mod = await import("../../engine/services/tokenRefresh.js");
    const out = mod.formatProviderCredentials(
      "xai",
      { apiKey: "k", accessToken: "t", refreshToken: "r" },
      null
    );
    expect(out).toEqual({ apiKey: "k", accessToken: "t" });
  });

  it("refreshTokenByProvider returns null when refreshToken missing", async () => {
    const mod = await import("../../engine/services/tokenRefresh.js");
    const out = await mod.refreshTokenByProvider("xai", { refreshToken: "" }, null);
    expect(out).toBeNull();
  });

  it("uses the discovered token endpoint and returns expiresIn for refreshed xAI tokens", async () => {
    const tokenUrl = "https://auth.x.ai/oauth2/token-from-discovery";
    fetchMock
      .mockResolvedValueOnce(Response.json({
        authorization_endpoint: "https://auth.x.ai/oauth2/authorize",
        token_endpoint: tokenUrl,
      }))
      .mockResolvedValueOnce(Response.json({
        access_token: "new-access",
        refresh_token: "old-refresh-rotated",
        expires_in: 900,
        id_token: "id-token",
      }));

    const mod = await import("../../engine/services/tokenRefresh.js");
    const out = await mod.refreshTokenByProvider(
      "xai",
      { refreshToken: "old-refresh" },
      null
    );

    expect(out).toEqual({
      accessToken: "new-access",
      refreshToken: "old-refresh-rotated",
      expiresIn: 900,
      idToken: "id-token",
    });
    expect(out).not.toHaveProperty("expiresAt");
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const [url, options] = fetchMock.mock.calls[1];
    expect(url).toBe(tokenUrl);
    expect(options).toMatchObject({
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    });
    expect(Object.fromEntries(options.body)).toEqual({
      grant_type: "refresh_token",
      client_id: "b1a00492-073a-47ea-816f-4c329264a828",
      refresh_token: "old-refresh",
    });
  });

  it("keeps the invalid-grant result when the fallback token endpoint rejects refresh", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }));

    const { refreshTokenByProvider } = await import("../../engine/services/tokenRefresh.js");

    expect(await refreshTokenByProvider("xai", { refreshToken: "expired-refresh" }, null))
      .toEqual({ error: "invalid_grant" });
    expect(fetchMock).toHaveBeenNthCalledWith(
      2, "https://auth.x.ai/oauth2/token", expect.objectContaining({ method: "POST" })
    );
  });
});
