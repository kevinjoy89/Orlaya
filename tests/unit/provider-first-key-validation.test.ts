import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/server/routes/api/provider-nodes/validate/route";

const secret = "fake-provider-credential";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(["openai-compatible", "anthropic-compatible"])("%s validation", type => {
  const validate = (local = true) => {
    vi.stubEnv("NINEROUTER_PEER_TOKEN", "fixture");
    return POST(new Request("http://localhost/api/provider-nodes/validate", {
      method: "POST",
      headers: { "x-9r-peer-token": "fixture", "x-9r-real-ip": local ? "127.0.0.1" : "8.8.8.8" },
      body: JSON.stringify({
        type, baseUrl: "http://127.0.0.1/v1", apiKey: secret, modelId: "custom", apiType: "responses",
      }),
    }));
  };

  it("keeps transport errors containing the key out of logs and responses", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error(secret, { cause: { code: secret } })));
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const failed = await validate();
    expect(failed.status).toBe(500);
    expect(await failed.text()).not.toContain(secret);
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret);
  });

  it("rejects remote access to internal targets and never forwards credentials on redirect", async () => {
    const upstream = vi.fn().mockResolvedValue(Response.redirect("https://example.org"));
    vi.stubGlobal("fetch", upstream);
    expect((await validate(false)).status).toBe(400);
    expect(upstream).not.toHaveBeenCalled();
    expect(await (await validate()).json()).toMatchObject({ valid: false });
    expect(upstream).toHaveBeenCalledWith("http://127.0.0.1/v1/models", expect.objectContaining({
      redirect: "error",
    }));
  });

  it("uses the selected protocol and model when listing is unavailable", async () => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(Response.json({}));
    vi.stubGlobal("fetch", upstream);
    expect(await (await validate()).json()).toMatchObject({ valid: true });
    const [url, options] = upstream.mock.calls[1];
    const anthropic = type === "anthropic-compatible";
    expect(url).toBe("http://127.0.0.1/v1/" + (anthropic ? "messages" : "responses"));
    expect(JSON.parse(options.body)).toMatchObject({
      model: "custom",
      ...(anthropic ? { messages: [{ role: "user", content: "ping" }] } : { input: "ping" }),
    });
    expect(options.headers[anthropic ? "x-api-key" : "Authorization"]).toBe(anthropic ? secret : "Bearer " + secret);
  });
});
