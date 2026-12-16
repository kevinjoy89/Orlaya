// The exported configuration carries every provider credential in plaintext
// (api keys, OAuth tokens, client secrets) and lands in the user's Downloads
// folder, so the file must be encrypted: readable only with the password that
// produced it, and tampered files must be rejected instead of imported.
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
  exportDb: vi.fn(),
  importDb: vi.fn(),
  getSettings: vi.fn(),
  verifyDashboardPassword: vi.fn(),
  hasValidCliToken: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  exportDb: mocks.exportDb,
  importDb: mocks.importDb,
  getSettings: mocks.getSettings,
}));

vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardPassword: mocks.verifyDashboardPassword,
}));

vi.mock("@/dashboardGuard", () => ({
  hasValidCliToken: mocks.hasValidCliToken,
}));

const { GET, POST } = await import("../../src/server/routes/api/settings/database/route.js");
const { encryptConfig, decryptConfig } = await import("../../src/lib/db/configEncryption.js");

const PAYLOAD = {
  settings: { requireLogin: true },
  providerConnections: [
    { id: "c1", provider: "sharellm", apiKey: "TOP_SECRET_PROVIDER_KEY", providerSpecificData: { accessToken: "NESTED_SECRET_TOKEN" } },
  ],
  apiKeys: [{ id: "k1", key: "sk-machine-keyid-crc12345", name: "default" }],
};

function exportRequest(password?: string) {
  return new Request("http://localhost/api/settings/database", {
    headers: password ? { "x-9r-password": password } : {},
  });
}

describe("configuration export encryption", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.exportDb.mockResolvedValue(PAYLOAD);
    mocks.importDb.mockResolvedValue(undefined);
    mocks.getSettings.mockResolvedValue({ password: "$2b$hash", requireLogin: true });
    mocks.verifyDashboardPassword.mockResolvedValue(true);
    mocks.hasValidCliToken.mockResolvedValue(false);
  });

  it("returns an encrypted envelope instead of the plaintext payload", async () => {
    const res = await GET(exportRequest("correct horse"));
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.orlayaConfig).toBe(1);
    expect(body.cipher).toBe("aes-256-gcm");
    expect(body.data).toEqual(expect.any(String));
    // No credential may appear in the exported bytes.
    const serialized = JSON.stringify(body);
    expect(serialized).not.toContain("TOP_SECRET_PROVIDER_KEY");
    expect(serialized).not.toContain("NESTED_SECRET_TOKEN");
    expect(serialized).not.toContain("sk-machine-keyid-crc12345");
  });

  it("round-trips the payload through the envelope", async () => {
    const envelope = await encryptConfig(PAYLOAD, "correct horse");

    expect(await decryptConfig(envelope, "correct horse")).toEqual(PAYLOAD);
  });

  it("refuses a wrong passphrase", async () => {
    const envelope = await encryptConfig(PAYLOAD, "correct horse");

    await expect(decryptConfig(envelope, "wrong horse")).rejects.toThrow(/Wrong passphrase/);
  });

  it("refuses a tampered file", async () => {
    const envelope = await encryptConfig(PAYLOAD, "correct horse");
    const tampered = { ...envelope, data: Buffer.from("{}").toString("base64") };

    await expect(decryptConfig(tampered, "correct horse")).rejects.toThrow(/Wrong passphrase/);
  });

  it("refuses an envelope whose salt, iv or tag has the wrong length", async () => {
    const envelope = await encryptConfig(PAYLOAD, "correct horse");
    const short = { ...envelope, salt: Buffer.alloc(8).toString("base64") };

    await expect(decryptConfig(short, "correct horse")).rejects.toThrow(/Not an Orlaya configuration envelope/);
  });

  it("refuses the export when the password is the factory default", async () => {
    mocks.getSettings.mockResolvedValue({ requireLogin: true });

    const res = await GET(exportRequest("123456"));
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.error).toMatch(/dashboard password/i);
  });

  it("refuses the export without a password at all", async () => {
    const res = await GET(exportRequest());

    expect(res.status).toBe(400);
  });

  it("still rejects a wrong dashboard password", async () => {
    mocks.verifyDashboardPassword.mockResolvedValue(false);

    const res = await GET(exportRequest("nope"));

    expect(res.status).toBe(401);
    expect(mocks.exportDb).not.toHaveBeenCalled();
  });

  it("imports an encrypted envelope with the passphrase", async () => {
    const envelope = await encryptConfig(PAYLOAD, "source machine password");

    const res = await POST(new Request("http://localhost/api/settings/database", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ envelope, password: "source machine password" }),
    }));

    expect(res.status).toBe(200);
    expect(mocks.importDb).toHaveBeenCalledWith(PAYLOAD);
  });

  it("rejects an encrypted envelope with the wrong passphrase", async () => {
    const envelope = await encryptConfig(PAYLOAD, "source machine password");

    const res = await POST(new Request("http://localhost/api/settings/database", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ envelope, password: "wrong" }),
    }));

    expect(res.status).toBe(400);
    expect(mocks.importDb).not.toHaveBeenCalled();
  });

  it("still imports a legacy plaintext backup behind the password check", async () => {
    const res = await POST(new Request("http://localhost/api/settings/database", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...PAYLOAD, password: "correct horse" }),
    }));

    expect(res.status).toBe(200);
    expect(mocks.importDb).toHaveBeenCalledWith(PAYLOAD);
  });

  it("rejects a legacy plaintext backup with a wrong password", async () => {
    mocks.verifyDashboardPassword.mockResolvedValue(false);

    const res = await POST(new Request("http://localhost/api/settings/database", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ...PAYLOAD, password: "nope" }),
    }));

    expect(res.status).toBe(401);
    expect(mocks.importDb).not.toHaveBeenCalled();
  });
});
