// SenseAudio ASR transport contract.
// Black-box tests against engine/handlers/sttCore.js: the provider is
// OpenAI-shaped (multipart POST /v1/audio/transcriptions), so the generic
// handler must post the file plus model with Bearer auth and pass upstream
// failures through untouched.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

import { handleSttCore } from "../../engine/handlers/sttCore.js";
import REGISTRY from "../../engine/providers/registry/index.js";
import { PROVIDER_MODELS } from "../../engine/config/providerModels.js";

const entry: any = REGISTRY.find((e) => e.id === "senseaudio");
const STTCFG = entry.sttConfig;
const CRED = { apiKey: "sk-sa-TEST" };

let fetchMock: any;

beforeEach(() => {
  fetchMock = vi.fn();
  globalThis.fetch = fetchMock as unknown as typeof fetch;
});

afterEach(() => {
  vi.restoreAllMocks();
});

function audioForm() {
  const fd = new FormData();
  fd.append("file", new Blob([new Uint8Array([0, 1, 2, 3])], { type: "audio/wav" }), "meeting.wav");
  return fd;
}

describe("senseaudio asr registration", () => {
  it("declares an OpenAI-shaped multipart config", () => {
    expect(STTCFG).toMatchObject({
      baseUrl: "https://api.senseaudio.cn/v1/audio/transcriptions",
      authType: "apikey",
      authHeader: "bearer",
      format: "openai",
      defaultModel: "senseaudio-asr-1.5-260319",
    });
    expect(entry.serviceKinds).toContain("stt");
  });

  it("lists the five batch recognition models as kind:stt", () => {
    const list: any[] = (PROVIDER_MODELS as any).senseaudio;
    const stt = list.filter((m: any) => (m.kind || m.type) === "stt").map((m: any) => m.id);
    expect(stt).toEqual([
      "senseaudio-asr-1.5-260319",
      "senseaudio-asr-lite-1.5-260319",
      "senseaudio-asr-pro-1.5-260319",
      "senseaudio-asr-deepthink-1.5-260319",
      "senseaudio-asr-check-1.5-260319",
    ]);
    // The WebSocket streaming model answers 500 on the batch endpoint, so it must
    // stay out of the STT catalog until a streaming transport exists
    expect(stt).not.toContain("senseaudio-asr-stream-1.5-260910");
  });
});

describe("senseaudio asr transport", () => {
  it("posts the file and model to /v1/audio/transcriptions with Bearer auth", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ text: "你好" }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );

    const res: any = await handleSttCore({
      provider: "senseaudio",
      model: "senseaudio-asr-pro-1.5-260319",
      formData: audioForm(),
      credentials: CRED,
      sttConfig: STTCFG,
      transport: undefined,
    });

    expect(res.success).toBe(true);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("https://api.senseaudio.cn/v1/audio/transcriptions");
    expect(init.headers.Authorization).toBe("Bearer sk-sa-TEST");
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.body.get("model")).toBe("senseaudio-asr-pro-1.5-260319");
    expect(init.body.get("file")).toBeTruthy();
  });

  it("forwards language and response_format when the client sends them", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ text: "hi" }), { status: 200, headers: { "Content-Type": "application/json" } }),
    );

    const fd = audioForm();
    fd.append("language", "zh");
    fd.append("response_format", "verbose_json");

    await handleSttCore({
      provider: "senseaudio",
      model: "senseaudio-asr-1.5-260319",
      formData: fd,
      credentials: CRED,
      sttConfig: STTCFG,
      transport: undefined,
    });

    const body = fetchMock.mock.calls[0][1].body;
    expect(body.get("language")).toBe("zh");
    expect(body.get("response_format")).toBe("verbose_json");
  });

  it("passes an upstream error through as a gateway error", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ code: "billing", message: "计费账户已被冻结" }), {
        status: 400,
        headers: { "Content-Type": "application/json" },
      }),
    );

    const res: any = await handleSttCore({
      provider: "senseaudio",
      model: "senseaudio-asr-1.5-260319",
      formData: audioForm(),
      credentials: CRED,
      sttConfig: STTCFG,
      transport: undefined,
    });

    expect(res.success).toBe(false);
    expect(res.status).toBe(400);
  });
});
