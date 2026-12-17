import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir: string;
let db: any;
let adapter: any;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-usage-duration-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  const driver = await import("@/lib/db/driver.js");
  adapter = await driver.getAdapter();
});

afterAll(() => {
  try {
    (global as any)._dbAdapter?.instance?.close?.();
  } catch {
    // closing a test adapter is best-effort
  }
  delete (global as any)._dbAdapter;
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("usage record latency", () => {
  it("forwards durationMs from saveUsageStats into the saved usage meta", async () => {
    const { saveUsageStats } = await import("../../engine/handlers/chatCore/requestDetail.ts");
    let captured: any = null;
    saveUsageStats({
      provider: "openai",
      model: "gpt-5",
      tokens: { prompt_tokens: 10, completion_tokens: 5, cached_tokens: 2 },
      connectionId: "conn-a",
      durationMs: 1234,
      silent: true,
      requestRecorder: {
        trackPendingRequest() {},
        async appendRequestLog() {},
        async saveRequestDetail() {},
        async saveRequestUsage(entry: any) {
          captured = entry;
        },
      },
    });
    expect(captured?.durationMs).toBe(1234);

    await db.saveRequestUsage(captured);
    const row = adapter.get(`SELECT meta FROM usageHistory WHERE provider = ? ORDER BY id DESC LIMIT 1`, ["openai"]);
    expect(JSON.parse(row.meta)).toMatchObject({ durationMs: 1234 });
  });

  it("keeps existing meta labels while adding latency", async () => {
    await db.saveRequestUsage({
      provider: "openai",
      model: "gpt-5",
      tokens: { prompt_tokens: 3, completion_tokens: 1 },
      connectionId: "conn-a",
      durationMs: 87.6,
      meta: { tool: "claude", requestedModel: "combo-name" },
      status: "ok",
    });
    const row = adapter.get(`SELECT meta FROM usageHistory ORDER BY id DESC LIMIT 1`);
    expect(JSON.parse(row.meta)).toEqual({ tool: "claude", requestedModel: "combo-name", durationMs: 88 });
  });

  it("omits duration when the caller cannot measure it", async () => {
    await db.saveRequestUsage({
      provider: "openai",
      model: "gpt-5",
      tokens: { prompt_tokens: 3, completion_tokens: 1 },
      connectionId: "conn-a",
      status: "ok",
    });
    const row = adapter.get(`SELECT meta FROM usageHistory ORDER BY id DESC LIMIT 1`);
    expect(JSON.parse(row.meta)).toEqual({});
  });
});
