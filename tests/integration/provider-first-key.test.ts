import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "orlaya-first-key-"));
vi.stubEnv("DATA_DIR", dir);
const nodes = await import("@/server/routes/api/provider-nodes/route");
const providers = await import("@/server/routes/api/providers/route");
const { getAdapter } = await import("@/lib/db/driver");
const db = await getAdapter();
afterAll(() => {
  db.close();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

const secret = "fake-credential-123456789";

describe.each(["openai-compatible", "anthropic-compatible"])("%s creation", (type) => {
  const create = (extra = {}) => nodes.POST(new Request("http://localhost/api/provider-nodes", {
    method: "POST",
    body: JSON.stringify({ type, name: "Local", prefix: "local", apiType: "responses", ...extra }),
  }));

  it.each([
    { apiKey: "", defaultModel: "ignored" },
    { apiKey: secret, defaultModel: "" },
    { apiKey: secret, defaultModel: "custom-model" },
  ])("saves the optional connection for model '$defaultModel'", async (input) => {
    const res = await create(input);
    expect(res.status).toBe(201);
    const { node } = await res.json();
    const list = await (await nodes.GET()).json();
    const saved = await (await providers.GET()).json();
    expect(JSON.stringify([node, list, saved])).not.toContain(secret);
    expect(list.nodes).toContainEqual(node);
    const matches = saved.connections.filter(c => c.provider === node.id);
    expect(matches).toHaveLength(input.apiKey ? 1 : 0);
    if (input.apiKey) {
      expect(matches[0]).toMatchObject({
        name: expect.stringMatching(/\S/), authType: "apikey", priority: 1, isActive: true,
        providerSpecificData: {
          baseUrl: node.baseUrl, prefix: "local", nodeName: "Local",
          ...(type === "openai-compatible" ? { apiType: "responses" } : {}),
        },
      });
      expect(matches[0].defaultModel ?? "").toBe(input.defaultModel);
    }
  });

  it("rolls back rejected credentials without logging them and permits retry", async () => {
    const before = await (await nodes.GET()).json();
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    db.exec(`CREATE TEMP TRIGGER reject_key BEFORE INSERT ON providerConnections
      BEGIN SELECT RAISE(ABORT, '${secret}'); END`);
    try {
      const failed = await create({ apiKey: secret });
      expect(failed.status).toBe(500);
      expect(await failed.text()).not.toContain(secret);
      expect(log.mock.calls.flat().map(String).join()).not.toContain(secret);
      expect(await (await nodes.GET()).json()).toEqual(before);
    } finally {
      db.exec("DROP TRIGGER reject_key");
      log.mockRestore();
    }
    expect((await create({ apiKey: secret })).status).toBe(201);
    expect((await (await nodes.GET()).json()).nodes).toHaveLength(before.nodes.length + 1);
  });
});
