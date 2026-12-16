// Guard for the speedtest module-local dictionary
//
// The module ships its own three-locale dictionary consumed by
// useSpeedtestI18n; this test pins (a) full parity between en / zh-CN / zh-TW
// key sets, (b) every t("key") referenced by module components being defined,
// and (c) no defined key going unused (dead entries drift from the UI).
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import { SPEEDTEST_TRANSLATIONS } from "../../src/panel/pages/dashboard/speedtest/i18n.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SPEEDTEST_DIR = join(REPO, "src/panel/pages/dashboard/speedtest");

function listModuleFiles(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) out.push(...listModuleFiles(p));
    else if (/\.tsx?$/.test(e.name) && e.name !== "i18n.ts") out.push(p);
  }
  return out;
}

function collectUsedKeys(): Set<string> {
  const used = new Set<string>();
  for (const file of listModuleFiles(SPEEDTEST_DIR)) {
    const src = readFileSync(file, "utf8");
    for (const m of src.matchAll(/\bt\(\s*["'](\w+)["']/g)) used.add(m[1]);
  }
  return used;
}

describe("speedtest module dictionary", () => {
  it("has full en / zh-CN / zh-TW key parity", () => {
    const keys = (loc: string) => Object.keys(SPEEDTEST_TRANSLATIONS[loc as keyof typeof SPEEDTEST_TRANSLATIONS]).sort();
    expect(keys("zh-CN")).toEqual(keys("en"));
    expect(keys("zh-TW")).toEqual(keys("en"));
    expect(keys("zh-CN").length).toBeGreaterThan(80);
  });

  it("defines every key used through t() in module files", () => {
    const defined = new Set(Object.keys(SPEEDTEST_TRANSLATIONS["zh-CN"]));
    const used = collectUsedKeys();
    const missing = [...used].filter((k) => !defined.has(k));
    expect(missing, "t() keys missing from SPEEDTEST_TRANSLATIONS").toEqual([]);
    expect(used.size).toBeGreaterThan(60);
  });

  it("keeps no dead entries (every defined key is used)", () => {
    const defined = new Set(Object.keys(SPEEDTEST_TRANSLATIONS["zh-CN"]));
    const used = collectUsedKeys();
    const dead = [...defined].filter((k) => !used.has(k));
    expect(dead, "SPEEDTEST_TRANSLATIONS entries never rendered").toEqual([]);
  });
});
