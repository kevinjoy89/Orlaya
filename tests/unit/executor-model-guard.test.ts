import { describe, it, expect } from "vitest";

// Regression: the gemini chat executor and the vertex executor interpolated
// the client-controlled model verbatim into provider URL paths — a model like
// "publishers/google/models/x/../../v1/other" or ending in "?x=1" escaped the
// intended endpoint with the caller's credentials attached. The vertex raw-key
// branch also put the unencoded key into the query string. Semantics mirror
// the repo-wide guard: reject "..", "//", "?" and "#"; single slashes
// ("models/gemini-2.5-flash") stay valid.

const DefaultExecutor = (await import("../../engine/executors/default.js")).default;

const VertexExecutor = (await import("../../engine/executors/vertex.js")).default;
const vertexExecutor = new VertexExecutor();

const makeDefault = () => {
  const ex = new DefaultExecutor("gemini");
  ex.config = {
    provider: "gemini",
    format: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/models",
  };
  return ex;
};

const VERTEX_CREDS = { providerSpecificData: { projectId: "proj-1", location: "us-central1" } };

describe("executor buildUrl: client-controlled model IDs cannot traverse the URL path", () => {
  const dangerous = [
    "models/x/../../v1/other",
    "../other",
    "m?x=1",
    "m#f",
    "a//b",
  ];

  it("default executor (gemini format) rejects traversal/injection model IDs", () => {
    const ex = makeDefault();
    for (const model of dangerous) {
      expect(() => ex.buildUrl(model, false, 0, {}), model).toThrow();
    }
  });

  it("vertex executor rejects traversal/injection model IDs", () => {
    for (const model of dangerous) {
      expect(() => vertexExecutor.buildUrl(model, false, 0, VERTEX_CREDS), model).toThrow();
    }
  });

  it("legitimate model IDs still build the expected endpoints", () => {
    const ex = makeDefault();
    expect(ex.buildUrl("models/gemini-2.5-flash", true, 0, {})).toContain(
      "/models/gemini-2.5-flash:streamGenerateContent?alt=sse",
    );
    expect(vertexExecutor.buildUrl("gemini-2.5-flash", false, 0, VERTEX_CREDS)).toContain(
      "/models/gemini-2.5-flash:generateContent",
    );
  });

  it("vertex raw-key branch URL-encodes the key in the query string", () => {
    // Raw-key branch: no SA/OAuth credential, plain apiKey goes into the query.
    const creds = { apiKey: "k&y=1", providerSpecificData: { location: "global" } };
    const url = vertexExecutor.buildUrl("gemini-2.5-flash", false, 0, creds);
    expect(url).toContain("key=k%26y%3D1");
    expect(url).not.toContain("&y=1");
  });
});
