// "Delete this model" removed a built-in model from the listings, but the
// model kept serving traffic: the router never consulted the deleted list, so
// the destructive action was a no-op apart from the listing.
//
// The router now refuses a deleted model, which is what the action promises.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  getDeletedModels: vi.fn(),
  getComboByName: vi.fn(),
  getModelAliases: vi.fn(),
  getProviderNodes: vi.fn(),
}));

vi.mock("@/lib/db/repos/disabledModelsRepo.js", async (importOriginal) => ({
  ...await importOriginal(),
  getDeletedModels: mocks.getDeletedModels,
}));

vi.mock("@/lib/localDb", () => ({
  getComboByName: mocks.getComboByName,
  getModelAliases: mocks.getModelAliases,
  getProviderNodes: mocks.getProviderNodes,
}));

const { getModelInfo } = await import("../../src/server/inference/services/model.js");
const { resetModelAvailabilityCache } = await import("../../src/lib/modelAvailability.js");

describe("deleted models at request time", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetModelAvailabilityCache();
    mocks.getComboByName.mockResolvedValue(null);
    mocks.getModelAliases.mockResolvedValue({});
    mocks.getProviderNodes.mockResolvedValue([]);
  });

  it("refuses a model the operator deleted", async () => {
    mocks.getDeletedModels.mockResolvedValue({ "glm-cn": ["glm-4.7"] });

    const info = await getModelInfo("glm-cn/glm-4.7");

    expect(info.provider).toBeNull();
  });

  it("still routes a model that was not deleted", async () => {
    mocks.getDeletedModels.mockResolvedValue({ "glm-cn": ["glm-4.7"] });

    const info = await getModelInfo("glm-cn/glm-5.3");

    expect(info.provider).toBeTruthy();
    expect(info.model).toBe("glm-5.3");
  });

  it("routes normally when nothing was deleted", async () => {
    mocks.getDeletedModels.mockResolvedValue({});

    const info = await getModelInfo("glm-cn/glm-4.7");

    expect(info.provider).toBeTruthy();
  });

  it("fails open when the deleted list cannot be read", async () => {
    mocks.getDeletedModels.mockRejectedValue(new Error("db down"));

    const info = await getModelInfo("glm-cn/glm-4.7");

    expect(info.provider).toBeTruthy();
  });
});
