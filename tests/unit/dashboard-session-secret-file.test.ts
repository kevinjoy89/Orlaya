import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { SignJWT } from "jose";

// The persisted jwt-secret file is only a cache of the generated signing key. A
// truncated file must never be loaded: an empty key disables every sign-in, and a
// tiny key lets a forged session through the dashboard guard.

vi.mock("@/lib/localDb", () => ({ getSettings: async () => ({}) }));

let dataDir: string;
let secretFile: string;

// The signing key is resolved when the module is evaluated, so every case loads a
// fresh module instance against its own DATA_DIR.
async function loadSessionModule() {
  vi.resetModules();
  process.env.DATA_DIR = dataDir;
  return import("@/lib/auth/dashboardSession");
}

function forgeSessionToken(key: string) {
  return new SignJWT({ authenticated: true })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("24h")
    .sign(new TextEncoder().encode(key));
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-dash-session-"));
  secretFile = path.join(dataDir, "jwt-secret");
  delete process.env.JWT_SECRET;
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("dashboardSession persisted signing key", () => {
  it("generates a secret file and issues a verifiable session when none exists", async () => {
    const session = await loadSessionModule();

    const token = await session.createDashboardAuthToken();

    expect(await session.verifyDashboardAuthToken(token)).toBe(true);
    expect(fs.statSync(secretFile).size).toBeGreaterThanOrEqual(32);
    expect(fs.readdirSync(dataDir)).toEqual(["jwt-secret"]);
  });

  it("regenerates a zero-length secret file instead of loading an unusable key", async () => {
    fs.writeFileSync(secretFile, "");
    const session = await loadSessionModule();

    const token = await session.createDashboardAuthToken();

    expect(await session.verifyDashboardAuthToken(token)).toBe(true);
    expect(fs.statSync(secretFile).size).toBeGreaterThanOrEqual(32);
    expect(fs.readdirSync(dataDir)).toEqual(["jwt-secret"]);
  });

  it("regenerates a one-character secret file so a forged session is rejected", async () => {
    fs.writeFileSync(secretFile, "a");
    const session = await loadSessionModule();

    expect(await session.verifyDashboardAuthToken(await forgeSessionToken("a"))).toBe(false);
    expect(fs.statSync(secretFile).size).toBeGreaterThanOrEqual(32);
    expect(fs.readdirSync(dataDir)).toEqual(["jwt-secret"]);
  });

  it("keeps a persisted secret that is long enough", async () => {
    const persisted = crypto.randomBytes(32).toString("hex");
    fs.writeFileSync(secretFile, persisted);
    const session = await loadSessionModule();

    expect(await session.verifyDashboardAuthToken(await forgeSessionToken(persisted))).toBe(true);
    expect(fs.readFileSync(secretFile, "utf8")).toBe(persisted);
  });
});
