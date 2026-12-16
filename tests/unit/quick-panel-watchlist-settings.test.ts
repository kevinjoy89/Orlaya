import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let dataDir: string;
let db: typeof import("@/lib/db/index.js");
let settingsRoute: typeof import("@/server/routes/api/settings/route");
let settingsRepo: typeof import("@/lib/db/repos/settingsRepo.js");

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-watchlist-"));
  process.env.DATA_DIR = dataDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  settingsRoute = await import("@/server/routes/api/settings/route");
  settingsRepo = await import("@/lib/db/repos/settingsRepo.js");
});

beforeEach(async () => {
  await db.importDb({ settings: {} });
});

afterAll(() => {
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function patchSettings(body: Record<string, unknown>) {
  return settingsRoute.PATCH(new Request("http://localhost/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  }));
}

it("starts with an empty watchlist so every enabled quota project is watched", async () => {
  expect(settingsRepo.DEFAULT_SETTINGS.quotaWatchlist).toEqual([]);
  const response = await settingsRoute.GET();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ quotaWatchlist: [] });
  expect(settingsRepo.mergeWithDefaults({}).quotaWatchlist).toEqual([]);
});

it("persists starred projects and rejects values that are not an id list", async () => {
  const saved = await patchSettings({ quotaWatchlist: ["conn-1", "local-agent-codex"] });
  expect(saved.status).toBe(200);
  expect(await saved.json()).toMatchObject({ quotaWatchlist: ["conn-1", "local-agent-codex"] });
  expect(await (await settingsRoute.GET()).json()).toMatchObject({
    quotaWatchlist: ["conn-1", "local-agent-codex"],
  });

  for (const invalid of ["conn-1", 3, null, {}, [1], [""], ["ok", null]]) {
    const response = await patchSettings({ quotaWatchlist: invalid });
    expect(response.status, JSON.stringify(invalid)).toBe(400);
  }
  expect(await (await settingsRoute.GET()).json()).toMatchObject({
    quotaWatchlist: ["conn-1", "local-agent-codex"],
  });
});

it("clears the watchlist back to the default scope", async () => {
  await patchSettings({ quotaWatchlist: ["conn-1"] });
  const cleared = await patchSettings({ quotaWatchlist: [] });
  expect(cleared.status).toBe(200);
  expect(await (await settingsRoute.GET()).json()).toMatchObject({ quotaWatchlist: [] });
});

it("keeps the watchlist across a restart by reading it back from the database", async () => {
  await patchSettings({ quotaWatchlist: ["conn-1", "conn-2"] });
  // Drop the module cache so the next read comes from the persisted row
  vi.resetModules();
  const freshRepo = await import("@/lib/db/repos/settingsRepo.js");
  expect(await freshRepo.getSettings()).toMatchObject({ quotaWatchlist: ["conn-1", "conn-2"] });
});

it("normalizes stored stars that were written by hand or by an older build", () => {
  const merged = settingsRepo.mergeWithDefaults({
    quotaWatchlist: ["conn-1", "conn-1", "", 42, null, "conn-2"],
  });
  expect(merged.quotaWatchlist).toEqual(["conn-1", "conn-2"]);
  expect(settingsRepo.mergeWithDefaults({ quotaWatchlist: "conn-1" }).quotaWatchlist).toEqual([]);
  expect(settingsRepo.mergeWithDefaults({ quotaWatchlist: { a: true } }).quotaWatchlist).toEqual([]);
});

it("carries the watchlist through configuration export and import", async () => {
  await patchSettings({ quotaWatchlist: ["conn-1"] });
  const backup = await db.exportDb();
  expect(backup.settings).toMatchObject({ quotaWatchlist: ["conn-1"] });
  await patchSettings({ quotaWatchlist: [] });
  await db.importDb(backup);
  expect(await (await settingsRoute.GET()).json()).toMatchObject({ quotaWatchlist: ["conn-1"] });
});
