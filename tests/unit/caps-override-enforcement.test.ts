// The dashboard lets an operator correct a model's context window or output
// limit. Those numbers used to reach the model *listings* only: every
// enforcement path (the max_tokens clamp, the history trim, the media
// stripping) read the static capability tables, so a request above the
// configured ceiling still reached the upstream and the listing advertised a
// limit the gateway never enforced.
//
// The override is now applied inside getCapabilitiesForModel(), which is the
// single seam all of those paths go through.
import { describe, it, expect, afterEach } from "vitest";
import {
  getCapabilitiesForModel,
  setCapabilityOverrides,
  getCapabilityOverrides,
} from "../../engine/providers/capabilities.js";
import { stripUnsupportedParams } from "../../engine/translator/concerns/paramSupport.js";

describe("operator capability overrides", () => {
  afterEach(() => {
    setCapabilityOverrides({});
  });

  it("keeps the static capabilities when no override is set", () => {
    const caps = getCapabilitiesForModel("volcengine-ark", "glm-5.3");

    expect(caps.maxOutput).toBeGreaterThan(0);
    expect(getCapabilityOverrides()).toEqual({});
  });

  it("applies an override to the runtime capability lookup", () => {
    setCapabilityOverrides({ "volcengine-ark|glm-5.3": { maxOutput: 32768, contextWindow: 512000 } });

    const caps = getCapabilitiesForModel("volcengine-ark", "glm-5.3");
    expect(caps.maxOutput).toBe(32768);
    expect(caps.contextWindow).toBe(512000);
  });

  it("leaves other models untouched", () => {
    setCapabilityOverrides({ "volcengine-ark|glm-5.3": { maxOutput: 32768 } });

    const other = getCapabilitiesForModel("volcengine-ark", "kimi-k2");
    expect(other.maxOutput).not.toBe(32768);
  });

  it("clamps max_tokens to the overridden ceiling", () => {
    setCapabilityOverrides({ "volcengine-ark|glm-5.3": { maxOutput: 32768 } });

    const body: any = { model: "glm-5.3", max_tokens: 60000 };
    stripUnsupportedParams("volcengine-ark", "glm-5.3", body);

    expect(body.max_tokens).toBe(32768);
  });

  it("does not clamp below the overridden ceiling", () => {
    setCapabilityOverrides({ "volcengine-ark|glm-5.3": { maxOutput: 32768 } });

    const body: any = { model: "glm-5.3", max_tokens: 4096 };
    stripUnsupportedParams("volcengine-ark", "glm-5.3", body);

    expect(body.max_tokens).toBe(4096);
  });

  it("clears the overrides again", () => {
    setCapabilityOverrides({ "volcengine-ark|glm-5.3": { maxOutput: 32768 } });
    setCapabilityOverrides({});

    const caps = getCapabilitiesForModel("volcengine-ark", "glm-5.3");
    expect(caps.maxOutput).not.toBe(32768);
  });
});
