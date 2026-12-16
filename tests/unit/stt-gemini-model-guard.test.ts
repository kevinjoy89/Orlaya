import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Regression: the gemini STT transport interpolated the client-controlled
// model (from the multipart form) verbatim into the URL path and the
// credential token verbatim into the query string. A model like
// "../v1beta/xxx" escapes the intended endpoint, and a token containing
// "&"/"#" corrupts the query. The sibling huggingface transport already
// rejects traversal; gemini-stt must too.

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

const { handleSttCore } = await import("../../engine/handlers/sttCore.js");

const makeForm = () => {
  const fd = new FormData();
  fd.append("file", new Blob([new Uint8Array([1, 2, 3])], { type: "audio/wav" }), "audio.wav");
  return fd;
};

const baseArgs = (model) => ({
  provider: "gemini",
  model,
  formData: makeForm(),
  credentials: { apiKey: "tok&en=1" },
  sttConfig: {
    format: "gemini-stt",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    authType: "bearer",
  },
});

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("sttCore gemini transport: model traversal and token encoding", () => {
  it("rejects traversal model IDs before any fetch", async () => {
    const result = await handleSttCore(baseArgs("models/../../v1/other"));
    expect(result.status || result.response?.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects query-injection model IDs before any fetch", async () => {
    const result = await handleSttCore(baseArgs("m?x=1"));
    expect(result.status || result.response?.status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("encodes the credential token in the query string for legitimate models", async () => {
    const result = await handleSttCore(baseArgs("gemini-2.5-flash"));
    expect(result.status || result.response?.status).toBe(200);
    const [calledUrl] = fetchMock.mock.calls[0];
    expect(calledUrl).toContain("key=tok%26en%3D1");
    expect(calledUrl).not.toContain("&en=1");
  });
});
