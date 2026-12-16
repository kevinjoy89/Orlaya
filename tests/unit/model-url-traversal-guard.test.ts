import { describe, it, expect } from "vitest";

// Regression: client-controlled model IDs were interpolated verbatim into
// provider URL paths. A model like "../billing" escapes the intended endpoint
// on the provider host with the caller's credentials attached. The guard
// semantics mirror sttCore/huggingface: reject "..", "//" and "?"/"#" while
// allowing single slashes (e.g. "fal-ai/flux", "black-forest-labs/FLUX.1").

const falAi = (await import("../../engine/handlers/imageProviders/falAi.js")).default;
const bfl = (await import("../../engine/handlers/imageProviders/blackForestLabs.js")).default;
const cloudflareAi = (await import("../../engine/handlers/imageProviders/cloudflareAi.js")).default;
const geminiImage = (await import("../../engine/handlers/imageProviders/gemini.js")).default;
const geminiEmbedding = (await import("../../engine/handlers/embeddingProviders/gemini.js")).default;

const CF_CREDS = { providerSpecificData: { accountId: "acc123" } };
const GEMINI_CREDS = { apiKey: "k" };

describe("provider buildUrl: client-controlled model IDs cannot traverse the URL path", () => {
  const dangerous = ["../billing", "models/foo/../../v1/other", "a?b=c", "x#y", "a//b"];

  it("falAi rejects traversal/injection model IDs", () => {
    for (const model of dangerous) {
      expect(() => falAi.buildUrl(model), model).toThrow();
    }
  });

  it("blackForestLabs rejects traversal/injection model IDs", () => {
    for (const model of dangerous) {
      expect(() => bfl.buildUrl(model), model).toThrow();
    }
  });

  it("cloudflareAi rejects traversal/injection model IDs", () => {
    for (const model of dangerous) {
      expect(() => cloudflareAi.buildUrl(model, CF_CREDS), model).toThrow();
    }
  });

  it("gemini image rejects traversal/injection model IDs", () => {
    for (const model of dangerous) {
      expect(() => geminiImage.buildUrl(model, GEMINI_CREDS), model).toThrow();
    }
  });

  it("gemini embedding rejects traversal/injection model IDs", () => {
    for (const model of dangerous) {
      expect(() => geminiEmbedding.buildUrl(model, GEMINI_CREDS), model).toThrow();
    }
  });

  it("legitimate model IDs with single slashes still build valid URLs", () => {
    expect(falAi.buildUrl("fal-ai/flux-lora")).toContain("fal-ai/flux-lora");
    expect(bfl.buildUrl("black-forest-labs/FLUX.1-schnell")).toContain("black-forest-labs/FLUX.1-schnell");
    expect(cloudflareAi.buildUrl("flux-1-schnell", CF_CREDS)).toContain("acc123/ai/run/flux-1-schnell");
    expect(geminiImage.buildUrl("models/imagen-4", GEMINI_CREDS)).toContain("models/imagen-4");
    expect(geminiEmbedding.buildUrl("text-embedding-004", GEMINI_CREDS)).toContain("models/text-embedding-004");
  });
});
