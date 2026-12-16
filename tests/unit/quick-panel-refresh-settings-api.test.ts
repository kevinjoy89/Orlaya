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
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-qp-refresh-"));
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
  return settingsRoute.PATCH(
    new Request("http://localhost/api/settings", {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

it("defaults the quick panel to auto refresh every 30 seconds", async () => {
  expect(settingsRepo.DEFAULT_SETTINGS.quickPanelAutoRefresh).toBe(true);
  expect(settingsRepo.DEFAULT_SETTINGS.quickPanelRefreshInterval).toBe(30);
  const response = await settingsRoute.GET();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    quickPanelAutoRefresh: true,
    quickPanelRefreshInterval: 30,
  });
});

it("keeps the panel refresh keys independent from the tray interval", async () => {
  await patchSettings({ quickPanelRefreshInterval: 15, trayUsageInterval: "5min" });
  expect(await (await settingsRoute.GET()).json()).toMatchObject({
    quickPanelRefreshInterval: 15,
    trayUsageInterval: "5min",
  });
});

it("persists auto refresh off and the chosen interval", async () => {
  const off = await patchSettings({ quickPanelAutoRefresh: false });
  expect(off.status).toBe(200);
  expect(await off.json()).toMatchObject({ quickPanelAutoRefresh: false });

  for (const seconds of [15, 60]) {
    const response = await patchSettings({ quickPanelRefreshInterval: seconds });
    expect(response.status, String(seconds)).toBe(200);
    expect(await (await settingsRoute.GET()).json()).toMatchObject({
      quickPanelAutoRefresh: false,
      quickPanelRefreshInterval: seconds,
    });
  }
});

it("rejects an unsupported interval or a non-boolean auto refresh switch", async () => {
  for (const invalid of [0, 5, 45, 120, -30, "30", 30.5, null, {}]) {
    const response = await patchSettings({ quickPanelRefreshInterval: invalid });
    expect(response.status, String(invalid)).toBe(400);
  }
  for (const invalid of ["false", 0, 1, null]) {
    const response = await patchSettings({ quickPanelAutoRefresh: invalid });
    expect(response.status, String(invalid)).toBe(400);
  }
  expect(await (await settingsRoute.GET()).json()).toMatchObject({
    quickPanelAutoRefresh: true,
    quickPanelRefreshInterval: 30,
  });
});

it("normalizes a stored value that is no longer supported", () => {
  expect(
    settingsRepo.mergeWithDefaults({ quickPanelRefreshInterval: 45 }).quickPanelRefreshInterval,
  ).toBe(30);
  expect(
    settingsRepo.mergeWithDefaults({ quickPanelAutoRefresh: "no" }).quickPanelAutoRefresh,
  ).toBe(true);
  expect(
    settingsRepo.mergeWithDefaults({ quickPanelAutoRefresh: false }).quickPanelAutoRefresh,
  ).toBe(false);
});

it("carries the panel refresh preferences through configuration export and import", async () => {
  await patchSettings({ quickPanelAutoRefresh: false, quickPanelRefreshInterval: 60 });
  const backup = await db.exportDb();
  expect(backup.settings).toMatchObject({
    quickPanelAutoRefresh: false,
    quickPanelRefreshInterval: 60,
  });
  await patchSettings({ quickPanelAutoRefresh: true, quickPanelRefreshInterval: 30 });
  await db.importDb(backup);
  expect(await (await settingsRoute.GET()).json()).toMatchObject({
    quickPanelAutoRefresh: false,
    quickPanelRefreshInterval: 60,
  });
});
