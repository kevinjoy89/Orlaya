// The dashboard API is a private control plane: several of its endpoints hand
// out credentials, and a cached copy would write those secrets to disk. Every
// dashboard API response therefore has to be marked as not cacheable - the
// handlers that carry a secret say so themselves, the rest inherit the rule.
import { describe, it, expect } from "vitest";

const { createGatewayApp } = await import("../../src/server/app.js");

describe("dashboard API cache policy", () => {
  it("marks dashboard API responses as not cacheable", async () => {
    const app = createGatewayApp({ rootDir: process.cwd() });

    const res = await app.dispatch(new Request("http://127.0.0.1:20128/api/health"));

    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("leaves the public LLM API alone", async () => {
    const app = createGatewayApp({ rootDir: process.cwd() });

    // A route of the public API: it is not part of the dashboard control
    // plane, so the blanket rule must not touch it.
    const res = await app.dispatch(
      new Request("http://127.0.0.1:20128/api/v1/models", {
        headers: { authorization: "Bearer not-a-real-key" },
      }),
    );

    expect(res.headers.get("cache-control")).not.toBe("no-store");
  });
});
