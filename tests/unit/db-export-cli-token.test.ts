import { describe, it, expect, vi, beforeEach } from "vitest";

// The database export/import endpoint demands a password re-authentication.
// It used to skip that check whenever the request merely carried an
// x-orlaya-cli-token header, so any dashboard session could read the whole
// database (provider credentials, OAuth tokens, gateway API keys) by adding
// an arbitrary header value.
const { cliTokenValid, passwordValid } = vi.hoisted(() => ({
  cliTokenValid: { value: false },
  passwordValid: { value: false },
}));

vi.mock("@/dashboardGuard", () => ({
  hasValidCliToken: vi.fn(async () => cliTokenValid.value),
}));

vi.mock("@/lib/auth/dashboardSession", () => ({
  verifyDashboardPassword: vi.fn(async () => passwordValid.value),
}));

vi.mock("@/lib/localDb", () => ({
  exportDb: vi.fn(async () => ({ settings: {}, providerConnections: [], apiKeys: [] })),
  importDb: vi.fn(async () => {}),
  // A stored password hash is what the export requires: the file is encrypted
  // with the passphrase, and a stored hash proves the user set one.
  getSettings: vi.fn(async () => ({ password: "stored-hash" })),
}));

vi.mock("@/lib/network/outboundProxy", () => ({ applyOutboundProxyEnv: vi.fn() }));
vi.mock("engine/services/combo.js", () => ({ resetComboRotation: vi.fn() }));
vi.mock("@/lib/dlp/index.js", () => ({ invalidateKnownSecrets: vi.fn() }));

const { GET, POST } = await import("../../src/server/routes/api/settings/database/route.js");

beforeEach(() => {
  cliTokenValid.value = false;
  passwordValid.value = false;
});

describe("database export/import re-authentication", () => {
  it("rejects a bogus cli token header instead of trusting its presence", async () => {
    const res = await GET(
      new Request("http://127.0.0.1:20128/api/settings/database", {
        headers: { "x-orlaya-cli-token": "totally-bogus" },
      })
    );
    expect(res.status).toBe(401);
  });

  it("rejects an export without a password or a valid cli token", async () => {
    const res = await GET(new Request("http://127.0.0.1:20128/api/settings/database"));
    expect(res.status).toBe(401);
  });

  it("allows the export when the cli token is valid", async () => {
    cliTokenValid.value = true;
    const res = await GET(
      new Request("http://127.0.0.1:20128/api/settings/database", {
        headers: { "x-orlaya-cli-token": "real-token", "x-9r-password": "correct" },
      })
    );
    expect(res.status).toBe(200);
  });

  it("allows the export when the password verifies", async () => {
    passwordValid.value = true;
    const res = await GET(
      new Request("http://127.0.0.1:20128/api/settings/database", {
        headers: { "x-9r-password": "correct" },
      })
    );
    expect(res.status).toBe(200);
  });

  it("refuses the export without a passphrase to encrypt the file with", async () => {
    cliTokenValid.value = true;
    const res = await GET(
      new Request("http://127.0.0.1:20128/api/settings/database", {
        headers: { "x-orlaya-cli-token": "real-token" },
      })
    );
    expect(res.status).toBe(400);
  });

  it("rejects an import that only carries a bogus cli token header", async () => {
    const res = await POST(
      new Request("http://127.0.0.1:20128/api/settings/database", {
        method: "POST",
        headers: { "content-type": "application/json", "x-orlaya-cli-token": "totally-bogus" },
        body: JSON.stringify({ settings: {} }),
      })
    );
    expect(res.status).toBe(401);
  });
});
