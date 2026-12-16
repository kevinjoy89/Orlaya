import { describe, expect, it } from "vitest";
import { detectAgentClientId } from "../../engine/utils/clientDetector.js";

describe("detectAgentClientId", () => {
  it("identifies pi from its detailed user agent", () => {
    expect(detectAgentClientId({ "user-agent": "pi/0.52.1 (darwin; node/v26.13.0; arm64)" }, {})).toBe("pi");
  });

  it("identifies pi from the short user agent", () => {
    expect(detectAgentClientId({ "user-agent": "pi" }, {})).toBe("pi");
  });

  it("prefers the explicit userAgent argument over headers", () => {
    expect(
      detectAgentClientId({ "user-agent": "curl/8.7.1" }, {}, "pi/0.52.1 (linux; node/v26.13.0; x64)")
    ).toBe("pi");
  });

  it("keeps the existing claude and opencode detection", () => {
    expect(detectAgentClientId({ "user-agent": "claude-cli/2.0.1" }, {})).toBe("claude");
    expect(detectAgentClientId({ "user-agent": "opencode/1.2.3" }, {})).toBe("opencode");
  });

  it("returns an empty id for unknown clients", () => {
    expect(detectAgentClientId({ "user-agent": "curl/8.7.1" }, {})).toBe("");
    expect(detectAgentClientId({}, {})).toBe("");
  });
});
