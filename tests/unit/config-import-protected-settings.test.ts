// A configuration import restores configuration, never the credentials of the
// machine the file came from.
//
// The import path does not require the dashboard password (the file's own
// passphrase decrypts it), and the AEAD tag only proves integrity - scrypt and
// AES-GCM are public algorithms, so anyone can produce a valid envelope. If an
// import could write `settings.password`, a dashboard session would be enough
// to install an attacker-chosen password and then use it to export every
// stored provider credential.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let tempDir: string;
let db: any;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "Orlaya-protected-settings-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
});

afterAll(() => {
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe("configuration import keeps the local credentials", () => {
  it("does not export the dashboard password or the MITM sudo secret", async () => {
    await db.updateSettings({
      password: "$2b$10$localhash",
      mitmSudoEncrypted: "encrypted-sudo",
      locale: "zh-CN",
    });

    const exported = await db.exportDb();

    expect(exported.settings.password).toBeUndefined();
    expect(exported.settings.mitmSudoEncrypted).toBeUndefined();
    // The rest of the configuration is still exported.
    expect(exported.settings.locale).toBe("zh-CN");
  });

  it("keeps the local password when an import carries another one", async () => {
    await db.updateSettings({ password: "$2b$10$localhash" });

    await db.importDb({
      settings: { password: "$2b$10$attackerhash", requireLogin: true },
      apiKeys: [],
      providerConnections: [],
    });

    const settings = await db.getSettings();
    expect(settings.password).toBe("$2b$10$localhash");
  });

  it("discards retired MITM settings from updates and imports", async () => {
    await db.updateSettings({ mitmSudoEncrypted: "local-sudo" });

    await db.importDb({
      settings: { mitmSudoEncrypted: "attacker-sudo", requireLogin: true },
    });

    const settings = await db.getSettings();
    expect(settings.mitmSudoEncrypted).toBeUndefined();
  });

  it("does not install a password on a machine that has none", async () => {
    await db.updateSettings({ password: null, mitmSudoEncrypted: null });

    await db.importDb({
      settings: { password: "$2b$10$attackerhash", mitmSudoEncrypted: "attacker-sudo" },
    });

    const settings = await db.getSettings();
    expect(settings.password).toBeFalsy();
    expect(settings.mitmSudoEncrypted).toBeFalsy();
  });

  it("still restores the configuration itself", async () => {
    await db.importDb({
      settings: { requireLogin: false, locale: "zh-CN" },
      apiKeys: [{ id: "k1", key: "sk-restored", name: "restored", machineId: "m1" }],
    });

    const settings = await db.getSettings();
    expect(settings.requireLogin).toBe(false);
    expect(settings.locale).toBe("zh-CN");

    const keys = await db.getApiKeys();
    expect(keys.map((k: any) => k.key)).toContain("sk-restored");
  });
});
