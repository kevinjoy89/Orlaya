import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "orlaya-copy-"));
vi.stubEnv("DATA_DIR", dir);
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const { createGatewayApp } = await import("@/server/app");
const { createDashboardAuthToken } = await import("@/lib/auth/dashboardSession");
const { dispatch } = createGatewayApp({ rootDir: process.cwd() });
const dashboard = { cookie: "auth_token=" + await createDashboardAuthToken() };

/**
 * Send a dashboard request through the gateway guard and route registry
 * @param path Provider endpoint suffix
 * @param method HTTP verb
 * @param headers Caller credentials
 * @param body Optional JSON payload
 * @returns The HTTP response
 */
function request(path = "", method = "GET", headers: HeadersInit = dashboard, body?: unknown) {
  return dispatch(new Request("http://127.0.0.1:20128/api/providers" + path, {
    method, headers, body: JSON.stringify(body),
  }));
}

it("identifies each saved key without returning it in ordinary responses", async () => {
  for (const suffix of ["1133", "2244"]) {
    const apiKey = "fake-provider-key-" + suffix;
    const saved = await request("", "POST", dashboard, { provider: "openai", name: suffix, apiKey });
    expect(saved.status).toBe(201);
    const data = await saved.json();
    expect(JSON.stringify(data)).not.toContain(apiKey);
    const { id } = data.connection;
    for (const path of ["", "/" + id]) {
      const response = await request(path);
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain(apiKey);
      expect(text).toContain("••••" + suffix);
    }
  }
});

it("only reveals the requested key to the console even with login disabled", async () => {
  const { createApiKey, updateSettings } = await import("@/lib/db/index");
  await updateSettings({ requireLogin: false });
  const inference = await createApiKey("inference", "test-machine");
  for (const suffix of ["3355", "4466"]) {
    const apiKey = "selected-provider-key-" + suffix;
    const saved = await request("", "POST", dashboard, { provider: "openai", name: suffix, apiKey });
    const { connection } = await saved.json();
    const path = "/" + connection.id + "/copy-key";
    for (const headers of [{}, { authorization: "Bearer " + inference.key }]) {
      const denied = await request(path, "POST", headers);
      expect(denied.status).toBe(401);
      expect(await denied.text()).not.toContain(apiKey);
    }
    const result = await request(path, "POST");
    expect(result.headers.get("cache-control")).toBe("no-store");
    expect(await result.json()).toEqual({ apiKey });
    await request("/" + connection.id, "DELETE");
    expect((await request(path, "POST")).status).toBe(404);
  }
});

it.each([
  ["oauth", "codex"],
  ["cookie", "grok-web"],
  ["apikey", "perplexity-web"],
])("excludes %s credentials for %s even if stored in the key column", async (authType, provider) => {
  const { createProviderConnection } = await import("@/lib/db/index");
  const connection = await createProviderConnection({
    authType, provider, name: provider, apiKey: "forbidden-credential", accessToken: "private-token",
  });
  const denied = await request("/" + connection.id + "/copy-key", "POST");
  expect(denied.status).toBe(404);
  expect(await denied.text()).not.toMatch(/forbidden-credential|private-token/);
  const detail = await request("/" + connection.id);
  expect(await detail.text()).not.toMatch(/apiKeyMasked|forbidden-credential|private-token/);
});

it("allows the local passwordless desktop shell with proof of identity and peer", async () => {
  const { updateSettings } = await import("@/lib/db/index");
  await updateSettings({ requireLogin: false });
  vi.stubEnv("ORLAYA_PANEL_GUARD_TOKEN", "test-shell");
  vi.stubEnv("NINEROUTER_PEER_TOKEN", "test-peer");
  const apiKey = "desktop-test-key";
  const saved = await request("", "POST", dashboard, { provider: "openai", name: "shell", apiKey });
  const { connection } = await saved.json();
  const path = "/" + connection.id + "/copy-key";
  const shell = { "user-agent": "OrlayaGuard/test-shell" };
  expect((await request(path, "POST", shell)).status).toBe(401);
  const local = { ...shell, "x-9r-peer-token": "test-peer", "x-9r-real-ip": "127.0.0.1" };
  expect(await (await request(path, "POST", local)).json()).toEqual({ apiKey });
  const foreign = await request(path, "POST", { ...local, "sec-fetch-site": "cross-site" });
  expect(foreign.status).toBe(401);
  await updateSettings({ requireLogin: true });
  expect((await request(path, "POST", local)).status).toBe(401);
});

it.each([
  ["xiaomi-mimo", "api_key", "api_key", true],
  ["xiaomi-mimo", "api_key", "session", false],
  ["xiaomi-mimo", "oauth", "api_key", false],
  ["kiro", "api_key", "api_key", true],
  ["kiro", "access_token", "api_key", false],
  ["kiro", "api_key", "session", false],
  ["other", "api_key", "api_key", false],
])("handles %s %s imports with method %s", async (provider, authType, authMethod, allowed) => {
  const { createProviderConnection } = await import("@/lib/db/index");
  const accessToken = "fixture-import-9988";
  const { id } = await createProviderConnection({
    provider, authType, accessToken, name: provider,
    providerSpecificData: { authMethod, mimoPassToken: "private-session" },
  });
  const detail = await (await request("/" + id)).text();
  expect(detail).not.toMatch(/fixture-import|private-session/);
  expect(detail.includes("••••9988")).toBe(allowed);
  const response = await request("/" + id + "/copy-key", "POST");
  if (allowed) expect(await response.json()).toEqual({ apiKey: accessToken });
  else expect(response.status).toBe(404);
});
