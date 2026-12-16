import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Regression coverage for the image-generation SSRF finding: urlToBase64 used a
// raw fetch() with no SSRF validation while the rest of the server-side fetch
// surface (search dispatcher) goes through fetchPublic. Any API-key holder
// could make the desktop gateway fetch internal targets (loopback dashboard,
// cloud metadata) and, on the binary-output path, read the bytes back.

const { lookupMock, fetchMock } = vi.hoisted(() => ({
  lookupMock: vi.fn(),
  fetchMock: vi.fn(),
}));

vi.mock("node:dns", () => ({
  default: { promises: { lookup: lookupMock } },
  promises: { lookup: lookupMock },
}));

const { urlToBase64 } = await import("../../engine/handlers/imageProviders/_base.js");

beforeEach(() => {
  vi.stubGlobal("fetch", fetchMock);
  lookupMock.mockReset();
  fetchMock.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("urlToBase64: SSRF guard on provider/client-controlled URLs", () => {
  it("rejects loopback URLs before any network call", async () => {
    await expect(urlToBase64("http://127.0.0.1:20128/dashboard/api/usage")).rejects.toThrow(/Blocked URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects cloud metadata endpoints before any network call", async () => {
    await expect(urlToBase64("http://169.254.169.254/latest/meta-data/")).rejects.toThrow(/Blocked URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects hostnames that resolve to internal addresses (nip.io-style bypass)", async () => {
    lookupMock.mockResolvedValue([{ address: "127.0.0.1", family: 4 }]);
    await expect(urlToBase64("http://rebind.example/image.png")).rejects.toThrow(/Blocked URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetches public URLs through the guarded path and returns base64", async () => {
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    fetchMock.mockResolvedValue(new Response(new Uint8Array([1, 2, 3]), { status: 200 }));
    const b64 = await urlToBase64("https://cdn.example.com/img.png");
    expect(b64).toBe(Buffer.from([1, 2, 3]).toString("base64"));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(init.redirect).toBe("manual");
  });

  it("re-validates redirect targets so a public URL cannot 30x to an internal host", async () => {
    lookupMock.mockResolvedValue([{ address: "93.184.216.34", family: 4 }]);
    fetchMock.mockResolvedValue(
      new Response(null, { status: 302, headers: { Location: "http://169.254.169.254/latest/meta-data/" } }),
    );
    await expect(urlToBase64("https://cdn.example.com/img.png")).rejects.toThrow(/Blocked URL/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
