import { describe, expect, it, vi } from "vitest";

vi.mock("@/models", () => ({
  getProxyPoolById: vi.fn(),
}));

const { getProxyPoolById } = await import("@/models");
const { resolveConnectionProxyConfig } = await import("../../src/lib/network/connectionProxy.js");

describe("existing relay pool proxy resolution", () => {
  it.each(["cloudflare", "vercel", "deno", "netlify"])("continues routing existing %s pools", async (type) => {
    getProxyPoolById.mockResolvedValue({
      id: "n1", isActive: true,
      proxyUrl: "https://relay-x.netlify.app/.netlify/functions/relay",
      type, strictProxy: false,
    });
    const cfg = await resolveConnectionProxyConfig({ proxyPoolId: "n1" });
    expect(cfg.source).toBe(type);
    expect(cfg.vercelRelayUrl).toBe("https://relay-x.netlify.app/.netlify/functions/relay");
    expect(cfg.connectionProxyEnabled).toBe(false);
  });
});
