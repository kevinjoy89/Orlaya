// Music generation contract: registry declaration + create/poll flow.
// Upstream is async (create returns a task_id, pending reports status), so the
// core owns the polling loop and the tests drive it with a stubbed fetch.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import REGISTRY from "../../engine/providers/registry/index.js";

const entry: any = REGISTRY.find((e) => e.id === "senseaudio");

describe("music registry", () => {
  it("declares the music kind with its async endpoints and model", () => {
    expect(entry.serviceKinds).toContain("music");
    expect(entry.musicConfig.baseUrl).toBe("https://api.senseaudio.cn/v2/music/song/create");
    expect(entry.musicConfig.statusUrl).toBe(
      "https://api.senseaudio.cn/v1/music/song/pending/{task_id}",
    );
    const musicModels = entry.models.filter((m: any) => m.kind === "music").map((m: any) => m.id);
    expect(musicModels).toEqual(["senseaudio-music-2.0-260626"]);
  });
});

describe("generateMusic", () => {
  let fetchMock: any;

  beforeEach(() => {
    fetchMock = vi.fn();
    // proxyAwareFetch captures the global fetch at module load, so stub before import
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("creates a task, polls PENDING then returns the SUCCESS snapshot", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ task_id: "task-1" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "PENDING" }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ status: "SUCCESS", response: { data: { audio_url: "https://cdn/a.mp3" } } }),
          { status: 200 },
        ),
      );

    const { generateMusic } = await import("../../engine/handlers/musicCore");
    const out: any = await generateMusic({
      provider: "senseaudio",
      model: "senseaudio-music-2.0-260626",
      body: { prompt: "a song about the sea", mode: "sing", unexpected: "dropped" } as any,
      credentials: { apiKey: "sk-test" },
      pollIntervalMs: 1,
    });

    expect(out.status).toBe(200);
    expect((out.body as any).status).toBe("SUCCESS");

    const [createUrl, createInit] = fetchMock.mock.calls[0];
    expect(createUrl).toBe("https://api.senseaudio.cn/v2/music/song/create");
    expect(createInit.headers.Authorization).toBe("Bearer sk-test");
    const createBody = JSON.parse(createInit.body);
    expect(createBody).toEqual({
      model: "senseaudio-music-2.0-260626",
      prompt: "a song about the sea",
      mode: "sing",
    });

    expect(fetchMock.mock.calls[1][0]).toBe("https://api.senseaudio.cn/v1/music/song/pending/task-1");
  });

  it("surfaces the upstream fail_reason", async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ task_id: "task-2" }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "FAILED", fail_reason: "quota exceeded" }), { status: 200 }),
      );

    const { generateMusic } = await import("../../engine/handlers/musicCore");
    await expect(
      generateMusic({
        provider: "senseaudio",
        model: "m",
        body: {},
        credentials: { apiKey: "k" },
        pollIntervalMs: 1,
      }),
    ).rejects.toThrow("quota exceeded");
  });

  it("rejects a create response without a task_id", async () => {
    fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }));

    const { generateMusic } = await import("../../engine/handlers/musicCore");
    await expect(
      generateMusic({
        provider: "senseaudio",
        model: "m",
        body: {},
        credentials: { apiKey: "k" },
        pollIntervalMs: 1,
      }),
    ).rejects.toThrow("no task_id");
  });

  it("reports a provider without musicConfig as unsupported", async () => {
    const { generateMusic } = await import("../../engine/handlers/musicCore");
    await expect(
      generateMusic({ provider: "openai", model: "m", body: {}, credentials: { apiKey: "k" } }),
    ).rejects.toThrow("does not support music generation");
  });
});

describe("minimax music (sync mode)", () => {
  let fetchMock: any;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("declares sync mode on both gateways with the same model", () => {
    const minimax: any = REGISTRY.find((e) => e.id === "minimax");
    const minimaxCn: any = REGISTRY.find((e) => e.id === "minimax-cn");
    expect(minimax.musicConfig).toEqual({ mode: "sync", baseUrl: "https://api.minimax.io/v1/music_generation" });
    expect(minimaxCn.musicConfig).toEqual({ mode: "sync", baseUrl: "https://api.minimaxi.com/v1/music_generation" });
    for (const entry of [minimax, minimaxCn]) {
      expect(entry.serviceKinds).toContain("music");
      expect(entry.models.filter((m: any) => m.kind === "music").map((m: any) => m.id)).toEqual(["music-3.0"]);
    }
  });

  it("returns base64 audio and forwards only whitelisted fields", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          data: { audio: "00010203", status: 2 },
          extra_info: { music_duration: 120000 },
          base_resp: { status_code: 0, status_msg: "success" },
        }),
        { status: 200 },
      ),
    );

    const { generateMusic } = await import("../../engine/handlers/musicCore");
    const out: any = await generateMusic({
      provider: "minimax",
      model: "music-3.0",
      body: { prompt: "lofi beat", lyrics: "[verse]...", unexpected: "dropped" } as any,
      credentials: { apiKey: "k" },
    });

    expect(out.status).toBe(200);
    expect((out.body as any).data.audio).toBe("AAECAw==");
    expect((out.body as any).data.audio_encoding).toBe("base64");

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.minimax.io/v1/music_generation");
    const sent = JSON.parse(init.body);
    expect(sent).toEqual({ model: "music-3.0", prompt: "lofi beat", lyrics: "[verse]..." });
    expect(sent.unexpected).toBeUndefined();
  });

  it("surfaces a non-zero base_resp as an error", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ base_resp: { status_code: 1004, status_msg: "login fail" } }), {
        status: 200,
      }),
    );

    const { generateMusic } = await import("../../engine/handlers/musicCore");
    await expect(
      generateMusic({ provider: "minimax", model: "music-3.0", body: {}, credentials: { apiKey: "k" } }),
    ).rejects.toThrow("login fail");
  });
});

describe("binary audio upstreams", () => {
  let fetchMock: any;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("streams ElevenLabs audio with its own auth header", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/mpeg" } }),
    );
    const { generateMusic } = await import("../../engine/handlers/musicCore");
    const out: any = await generateMusic({
      provider: "elevenlabs",
      model: "music_v2_5",
      body: { prompt: "lofi", music_length_ms: 5000, params: "ignored" } as any,
      credentials: { apiKey: "sk-el" },
    });

    expect("audio" in out).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.elevenlabs.io/v1/music");
    expect(init.headers["xi-api-key"]).toBe("sk-el");
    expect(init.headers.Authorization).toBeUndefined();
    expect(init.headers.Accept).toBe("audio/*");
    expect(JSON.parse(init.body)).toEqual({
      model: "music_v2_5",
      prompt: "lofi",
      music_length_ms: 5000,
    });
  });

  it("posts multipart for Stability without pinning Content-Type", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), { status: 200, headers: { "content-type": "audio/mpeg" } }),
    );
    const { generateMusic } = await import("../../engine/handlers/musicCore");
    const out: any = await generateMusic({
      provider: "stability-ai",
      model: "stable-audio-2",
      body: { prompt: "rain on a roof", duration: 10 },
      credentials: { apiKey: "sk-st" },
    });

    expect("audio" in out).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.stability.ai/v2beta/audio/stable-audio-2/text-to-audio");
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.body.get("prompt")).toBe("rain on a roof");
    expect(init.body.get("duration")).toBe("10");
    expect(init.body.get("model")).toBe("stable-audio-2");
    expect(init.headers["Content-Type"]).toBeUndefined();
    expect(init.headers.Authorization).toBe("Bearer sk-st");
  });
});

describe("fal queue music", () => {
  let fetchMock: any;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("submits with Key auth, polls the queue, and returns the final payload", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            status_url: "https://queue.fal.run/status/abc",
            response_url: "https://queue.fal.run/response/abc",
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "IN_PROGRESS" }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: "COMPLETED" }), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ audio: { url: "https://v3.fal.media/files/a.wav" } }), { status: 200 }),
      );

    const { generateMusic } = await import("../../engine/handlers/musicCore");
    const out: any = await generateMusic({
      provider: "fal-ai",
      model: "fal-ai/lyria2",
      body: { prompt: "ambient river", unexpected: "dropped" } as any,
      credentials: { apiKey: "fal-key" },
      pollIntervalMs: 1,
    });

    expect(out.body.audio.url).toBe("https://v3.fal.media/files/a.wav");
    const [submitUrl, submitInit] = fetchMock.mock.calls[0];
    expect(submitUrl).toBe("https://queue.fal.run/fal-ai/lyria2");
    expect(submitInit.headers.Authorization).toBe("Key fal-key");
    expect(JSON.parse(submitInit.body)).toEqual({ model: "fal-ai/lyria2", prompt: "ambient river" });
    expect(fetchMock.mock.calls[3][0]).toBe("https://queue.fal.run/response/abc");
  });

  it("surfaces a FAILED queue status", async () => {
    fetchMock
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status_url: "https://queue.fal.run/status/x", response_url: "https://queue.fal.run/response/x" }), {
          status: 200,
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: "FAILED", error: "model overloaded" }), { status: 200 }),
      );

    const { generateMusic } = await import("../../engine/handlers/musicCore");
    await expect(
      generateMusic({
        provider: "fal-ai",
        model: "fal-ai/lyria2",
        body: { prompt: "x" },
        credentials: { apiKey: "k" },
        pollIntervalMs: 1,
      }),
    ).rejects.toThrow("model overloaded");
  });
});
