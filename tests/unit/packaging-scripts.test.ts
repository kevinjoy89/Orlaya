import { describe, it, expect } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { shouldSkipNpmInstall } from "../../tools/build-server.mjs";
import { resolveCargoTargetDir } from "../../desktop-tauri/scripts/pack-artifacts.mjs";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

function createTempBuildWorkspace() {
  const root = mkdtempSync(join(tmpdir(), "orlaya-pack-test-"));
  writeFileSync(join(root, "package.json"), JSON.stringify({ name: "test", private: true }));
  mkdirSync(join(root, "node_modules"), { recursive: true });
  for (const pkg of ["vite", "esbuild"]) {
    const pkgDir = join(root, "node_modules", pkg);
    mkdirSync(pkgDir, { recursive: true });
    writeFileSync(join(pkgDir, "package.json"), JSON.stringify({ name: pkg, version: "1.0.0" }));
  }
  const stamp = join(root, "node_modules", ".package-lock.json");
  writeFileSync(stamp, "{}");
  const baseMs = Date.now();
  utimesSync(join(root, "package.json"), (baseMs - 5000) / 1000, (baseMs - 5000) / 1000);
  utimesSync(stamp, baseMs / 1000, baseMs / 1000);
  return { root, stamp };
}

describe("packaging scripts", () => {
  it("skips npm install when node_modules matches package.json unless forced", () => {
    const { root, stamp } = createTempBuildWorkspace();
    try {
      expect(shouldSkipNpmInstall(root, [], {}).skip).toBe(true);
      expect(shouldSkipNpmInstall(root, ["--force-install"], {}).skip).toBe(false);
      expect(shouldSkipNpmInstall(root, ["--skip-install"], {}).skip).toBe(true);
      expect(shouldSkipNpmInstall(root, [], { ORLAYA_SKIP_NPM_INSTALL: "1" }).skip).toBe(true);

      const futureSec = (Date.now() + 10_000) / 1000;
      utimesSync(join(root, "package.json"), futureSec, futureSec);
      expect(shouldSkipNpmInstall(root, [], {}).skip).toBe(false);
      expect(shouldSkipNpmInstall(root, ["--skip-install"], {}).skip).toBe(true);

      rmSync(stamp);
      expect(shouldSkipNpmInstall(root, [], {}).skip).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("requires core build packages before skipping npm install", () => {
    const { root } = createTempBuildWorkspace();
    try {
      rmSync(join(root, "node_modules", "vite", "package.json"));
      expect(shouldSkipNpmInstall(root, [], {}).skip).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("resolves Cargo target dir across CLI flag, env, cargo metadata, and fallback", () => {
    const fallbackDir = join(REPO_ROOT, "desktop-tauri", "src-tauri", "target");
    expect(
      resolveCargoTargetDir({
        cliTargetDir: "/tmp/cli-target",
        envTargetDir: "/tmp/env-target",
        readMetadataTargetDir: () => "/tmp/meta-target",
        fallbackDir,
      }),
    ).toBe(resolve("/tmp/cli-target"));

    expect(
      resolveCargoTargetDir({
        cliTargetDir: undefined,
        envTargetDir: "/tmp/env-target",
        readMetadataTargetDir: () => "/tmp/meta-target",
        fallbackDir,
      }),
    ).toBe(resolve("/tmp/env-target"));

    expect(
      resolveCargoTargetDir({
        cliTargetDir: undefined,
        envTargetDir: "",
        readMetadataTargetDir: () => "/tmp/meta-target",
        fallbackDir,
      }),
    ).toBe(resolve("/tmp/meta-target"));

    expect(
      resolveCargoTargetDir({
        cliTargetDir: undefined,
        envTargetDir: "",
        readMetadataTargetDir: () => undefined,
        fallbackDir,
      }),
    ).toBe(resolve(fallbackDir));
  });

  it("wires pack:local to verbose packaging, checksum verification, and macOS smoke checks", () => {
    const pkg = JSON.parse(readFileSync(join(REPO_ROOT, "desktop-tauri", "package.json"), "utf8"));
    const packLocalSrc = readFileSync(
      join(REPO_ROOT, "desktop-tauri", "scripts", "pack-local.mjs"),
      "utf8",
    );
    expect(pkg.scripts["pack:local"]).toBe("node scripts/pack-local.mjs");
    expect(packLocalSrc).toContain("--verbose");
    expect(packLocalSrc).toContain("pack-artifacts.mjs");
    expect(packLocalSrc).toContain("--verify");
    expect(packLocalSrc).toContain("bundle_dmg.sh");
    expect(packLocalSrc).toContain("-mountpoint");
  });
});
