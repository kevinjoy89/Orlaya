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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-quota-mask-"));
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

it("defaults account masking to on so the quick panel masks accounts out of the box", async () => {
  expect(settingsRepo.DEFAULT_SETTINGS.maskAccountInfo).toBe(true);
  const response = await settingsRoute.GET();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ maskAccountInfo: true });
  expect(settingsRepo.mergeWithDefaults({}).maskAccountInfo).toBe(true);
  expect(settingsRepo.mergeWithDefaults({ maskAccountInfo: "no" }).maskAccountInfo).toBe(true);
});

it("persists the account masking preference and rejects non-boolean values", async () => {
  const off = await patchSettings({ maskAccountInfo: false });
  expect(off.status).toBe(200);
  expect(await off.json()).toMatchObject({ maskAccountInfo: false });
  expect(await (await settingsRoute.GET()).json()).toMatchObject({ maskAccountInfo: false });

  for (const invalid of ["false", 0, null, {}]) {
    const response = await patchSettings({ maskAccountInfo: invalid });
    expect(response.status, String(invalid)).toBe(400);
  }
  expect(await (await settingsRoute.GET()).json()).toMatchObject({ maskAccountInfo: false });

  const on = await patchSettings({ maskAccountInfo: true });
  expect(on.status).toBe(200);
  expect(await (await settingsRoute.GET()).json()).toMatchObject({ maskAccountInfo: true });
});

it("carries the masking preference through configuration export and import", async () => {
  await patchSettings({ maskAccountInfo: false });
  const backup = await db.exportDb();
  expect(backup.settings).toMatchObject({ maskAccountInfo: false });
  await patchSettings({ maskAccountInfo: true });
  await db.importDb(backup);
  expect(await (await settingsRoute.GET()).json()).toMatchObject({ maskAccountInfo: false });
});
