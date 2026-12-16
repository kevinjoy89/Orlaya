import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import * as signatures from "../../engine/services/thoughtSignatureStore.js";

let dataDir: string;
let existingKv: ReturnType<typeof import("@/lib/db/helpers/kvStore.js").makeKv>;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), "orlaya-thought-signatures-"));
  vi.stubEnv("DATA_DIR", dataDir);
  const { makeKv } = await import("@/lib/db/helpers/kvStore.js");
  existingKv = makeKv("gemini_thought_signatures");
  await existingKv.set("session:old-call", { signature: "legacy signature" });

  const { installThoughtSignatureStorage } = await import("@/server/inference/services/thoughtSignaturePersistence.js");
  installThoughtSignatureStorage();
});

afterAll(() => {
  signatures.setThoughtSignatureStorage(null);
  vi.unstubAllEnvs();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

describe("gateway thought signature persistence", () => {
  it("reads a legacy SQLite row on a cold async lookup and warms the sync cache", async () => {
    expect(signatures.getGeminiThoughtSignatureSync("old-call", "session", "gemini")).toBeNull();
    expect(await signatures.getGeminiThoughtSignature("old-call", "session", "gemini")).toBe("legacy signature");
    expect(signatures.getGeminiThoughtSignatureSync("old-call", "session", "gemini")).toBe("legacy signature");
  });

  it("preserves model-family isolation on SQLite reads and removes expired rows", async () => {
    await existingKv.set("typed-call", { signature: "claude signature", family: "claude" });
    await existingKv.set("expired-call", { signature: "expired signature", expiresAt: Date.now() - 1 });

    expect(await signatures.getGeminiThoughtSignature("typed-call", null, "gemini")).toBeNull();
    expect(signatures.getGeminiThoughtSignatureSync("typed-call")).toBeNull();
    expect(await signatures.getGeminiThoughtSignature("typed-call", null, "claude")).toBe("claude signature");
    expect(await signatures.getGeminiThoughtSignature("expired-call")).toBeNull();
    await vi.waitFor(async () => expect(await existingKv.get("expired-call")).toBeNull());
  });

  it("writes new entries with both existing keys and the seven-day expiration", async () => {
    signatures.storeGeminiThoughtSignature("new-call", "gemini signature", "session", "gemini-3.8-flash");

    await vi.waitFor(async () => {
      const row = await existingKv.get("session:new-call");
      expect(row).toMatchObject({
        signature: "gemini signature",
        family: "gemini",
        createdAt: expect.any(Number),
        expiresAt: expect.any(Number),
      });
      expect(row.expiresAt - row.createdAt).toBe(7 * 24 * 60 * 60 * 1000);
      expect(await existingKv.get("new-call")).toEqual(row);
    });
  });
});
