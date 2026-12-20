import { afterEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/server/routes/api/provider-nodes/validate/route";

const secret = "fake-provider-credential";
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe.each(["openai-compatible", "anthropic-compatible"])("%s validation", type => {
  const validate = (local = true, includeModels = false, apiKey: unknown = secret) => {
    vi.stubEnv("NINEROUTER_PEER_TOKEN", "fixture");
    return POST(new Request("http://localhost/api/provider-nodes/validate", {
      method: "POST",
      headers: { "x-9r-peer-token": "fixture", "x-9r-real-ip": local ? "127.0.0.1" : "8.8.8.8" },
      body: JSON.stringify({
        type, includeModels, baseUrl: "http://127.0.0.1/v1", apiKey, modelId: "custom", apiType: "responses",
      }),
    }));
  };

  it("discovers unique IDs without echoing credentials or metadata", async () => {
    const upstream = vi.fn().mockResolvedValue(Response.json({
      data: [{ id: "alpha", metadata: secret }, { id: " beta " }, { id: "alpha" }, { id: secret }, {}],
    }));
    vi.stubGlobal("fetch", upstream);
    expect(await (await validate(true, true, " " + secret + " ")).json()).toEqual({ valid: true, models: ["alpha", "beta"] });
    const [url, { headers }] = upstream.mock.calls[0];
    expect(url).toBe("http://127.0.0.1/v1/models");
    expect(headers.Authorization).toBe("Bearer " + secret);
    if (type === "anthropic-compatible") expect(headers["x-api-key"]).toBe(secret);
  });

  it("never sends inference requests while fetching models, even with a manual model", async () => {
    const upstream = vi.fn().mockResolvedValueOnce(new Response(secret, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockResolvedValueOnce(Response.json({ data: "bad" }));
    vi.stubGlobal("fetch", upstream);
    expect((await validate(false, true)).status).toBe(400);
    const failure = await (await validate(true, true)).json();
    expect(failure.valid).toBe(false);
    expect(JSON.stringify(failure)).not.toContain(secret);
    expect(await (await validate(true, true)).json()).toEqual({ valid: true, models: [] });
    expect(await (await validate(true, true)).json()).toMatchObject({ valid: false });
    expect(upstream).toHaveBeenCalledTimes(3);
  });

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

  it("rejects a successful HTML page as proof of authorization", async () => {
    const html = () => new Response("<html>Sign in</html>", { headers: { "Content-Type": "text/html" } });
    const upstream = vi.fn().mockResolvedValueOnce(html()).mockResolvedValueOnce(html());
    vi.stubGlobal("fetch", upstream);
    expect(await (await validate()).json()).toMatchObject({ valid: false });
  });

  it.each([403, 404])("uses the selected protocol and model when listing returns %i", async status => {
    const upstream = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status }))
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
