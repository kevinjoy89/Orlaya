import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";

const originalDataDir = process.env.DATA_DIR;
let dataDir: string;
let db: typeof import("@/lib/db/index.js");
let settingsRoute: typeof import("@/server/routes/api/settings/route");

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-usage-currency-"));
  process.env.DATA_DIR = dataDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  settingsRoute = await import("@/server/routes/api/settings/route");
});

beforeEach(async () => {
  await db.importDb({ settings: {} });
});

afterAll(() => {
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
  fs.rmSync(dataDir, { recursive: true, force: true });
});

function patchCurrency(usageCostCurrency: unknown) {
  return settingsRoute.PATCH(new Request("http://localhost/api/settings", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ usageCostCurrency }),
  }));
}

it("defaults existing configurations without a display currency to USD", async () => {
  const response = await settingsRoute.GET();
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ usageCostCurrency: "USD" });
});

it("persists changes to CNY and USD, and rejects unsupported values", async () => {
  const cny = await patchCurrency("CNY");
  expect(cny.status).toBe(200);
  expect(await cny.json()).toMatchObject({ usageCostCurrency: "CNY" });
  expect((await patchCurrency("EUR")).status).toBe(400);
  expect((await patchCurrency(null)).status).toBe(400);
  expect(await (await settingsRoute.GET()).json()).toMatchObject({ usageCostCurrency: "CNY" });

  const usd = await patchCurrency("USD");
  expect(usd.status).toBe(200);
  expect(await (await settingsRoute.GET()).json()).toMatchObject({ usageCostCurrency: "USD" });
});

it("restores a saved display currency through the existing configuration export", async () => {
  await patchCurrency("CNY");
  const backup = await db.exportDb();
  expect(backup.settings).toMatchObject({ usageCostCurrency: "CNY" });

  await patchCurrency("USD");
  await db.importDb(backup);
  expect(await (await settingsRoute.GET()).json()).toMatchObject({ usageCostCurrency: "CNY" });
});
