import { describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

async function loadWithDataDir(dataDir: string) {
  const old = process.env.DATA_DIR;
  process.env.DATA_DIR = dataDir;
  vi.resetModules();
  try {
    return await import("../../src/shared/utils/machineId.js");
  } finally {
    if (old === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = old;
  }
}

describe("ensureCliAuthMaterial", () => {
  it("provisions machine-id and auth/cli-secret on a fresh data dir", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-cli-auth-"));
    const mod = await loadWithDataDir(dir);

    expect(fs.existsSync(path.join(dir, "machine-id"))).toBe(false);
    expect(fs.existsSync(path.join(dir, "auth", "cli-secret"))).toBe(false);

    mod.ensureCliAuthMaterial();

    const machineId = fs.readFileSync(path.join(dir, "machine-id"), "utf8").trim();
    const secret = fs.readFileSync(path.join(dir, "auth", "cli-secret"), "utf8").trim();
    expect(machineId.length).toBeGreaterThan(0);
    expect(secret.length).toBeGreaterThan(0);

    // Idempotent: a second call keeps the same material (shell token stays stable).
    mod.ensureCliAuthMaterial();
    const mod2 = await loadWithDataDir(dir);
    // Derive the shell token the same way tray_usage.rs does and confirm the
    // gateway side agrees (same formula, same files).
    const crypto = await import("node:crypto");
    const digest = crypto.createHash("sha256").update(machineId + "orlaya-cli-auth" + secret).digest("hex");
    const token = await mod2.getConsistentMachineId("orlaya-cli-auth");
    expect(token).toBe(digest.substring(0, 16));
    fs.rmSync(dir, { recursive: true, force: true });
  });
});
