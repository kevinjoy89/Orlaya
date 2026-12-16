// Two writers used to disagree about what an update means: the batch upsert
// merged the new fields into the stored record, while the replace path
// rebuilt the record from scratch and dropped everything the caller omitted.
// A PUT that left the capabilities out therefore erased them — a silent data
// loss that the listing then reported as "never configured".
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-custom-model-"));
process.env.DATA_DIR = tmpRoot;

const { addCustomModel, replaceCustomModel, getCustomModels } = await import(
  "../../src/lib/db/repos/aliasRepo.js"
);

afterAll(() => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // best effort cleanup
  }
});

function findModel(models: any[], id: string) {
  return models.find((m) => m?.id === id);
}

describe("custom model update semantics", () => {
  beforeAll(async () => {
    await addCustomModel({
      providerAlias: "openai",
      id: "gpt-x",
      type: "llm",
      name: "GPT X",
      caps: { vision: true, contextWindow: 300000 },
    });
  });

  it("keeps the stored capabilities when an update omits them", async () => {
    await replaceCustomModel({
      providerAlias: "openai",
      id: "gpt-x",
      type: "llm",
      name: "GPT X renamed",
    });

    const stored = findModel(await getCustomModels(), "gpt-x");
    expect(stored.caps).toEqual({ vision: true, contextWindow: 300000 });
    expect(stored.name).toBe("GPT X renamed");
  });

  it("applies the capabilities when an update provides them", async () => {
    await replaceCustomModel({
      providerAlias: "openai",
      id: "gpt-x",
      type: "llm",
      caps: { vision: false, maxOutput: 8192 },
    });

    const stored = findModel(await getCustomModels(), "gpt-x");
    expect(stored.caps).toEqual({ vision: false, maxOutput: 8192 });
  });

  it("keeps the stored capabilities on the batch upsert path too", async () => {
    const { addCustomModelsBatch } = await import("../../src/lib/db/repos/aliasRepo.js");
    await addCustomModelsBatch([{ providerAlias: "openai", id: "gpt-x", type: "llm" }]);

    const stored = findModel(await getCustomModels(), "gpt-x");
    expect(stored.caps).toEqual({ vision: false, maxOutput: 8192 });
  });
});
