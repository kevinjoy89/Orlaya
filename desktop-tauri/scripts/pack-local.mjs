#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { resolveCargoTargetDir } from "./pack-artifacts.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHELL_ROOT = resolve(HERE, "..");
const REPO_ROOT = resolve(SHELL_ROOT, "..");

function log(msg) {
  console.log(`[pack:local] ${msg}`);
}

function fail(msg) {
  console.error(`[pack:local] ERROR: ${msg}`);
  process.exit(1);
}

function argOf(argv, name) {
  const idx = argv.indexOf(name);
  if (idx !== -1 && argv[idx + 1]) return argv[idx + 1];
  const eq = argv.find((arg) => arg.startsWith(`${name}=`));
  return eq !== undefined ? eq.slice(name.length + 1) : undefined;
}

function defaultTriple() {
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  if (process.platform === "darwin") return `${arch}-apple-darwin`;
  if (process.platform === "win32") return `${arch}-pc-windows-msvc`;
  return `${arch}-unknown-linux-gnu`;
}

function defaultBundles() {
  if (process.platform === "darwin") return "dmg";
  if (process.platform === "win32") return "nsis";
  return "deb";
}

function cleanupMacOsTempDmgs(bundleDir) {
  const macosDir = join(bundleDir, "macos");
  if (!existsSync(macosDir)) return;
  for (const name of readdirSync(macosDir)) {
    if (name.startsWith("rw.") && name.endsWith(".dmg")) {
      const target = join(macosDir, name);
      rmSync(target, { force: true });
      log(`removed stale temporary dmg: ${target}`);
    }
  }
}

function ensureNoConflictingMount() {
  if (process.platform !== "darwin") return;
  const conflict = "/Volumes/Orlaya";
  if (existsSync(conflict)) {
    fail(
      `conflicting volume is already mounted at ${conflict}; detach it with "hdiutil detach ${conflict}" before packaging`,
    );
  }
}

function runSync(cmd, args, { cwd = SHELL_ROOT, env } = {}) {
  const executable = process.platform === "win32" && cmd === "npm" ? "npm.cmd" : cmd;
  log(`$ ${executable} ${args.join(" ")}`);
  execFileSync(executable, args, {
    cwd,
    stdio: "inherit",
    env: { ...process.env, ...env },
    shell: process.platform === "win32",
  });
}

function runStreaming(cmd, args, { cwd = SHELL_ROOT, env } = {}) {
  const executable = process.platform === "win32" && cmd === "npx" ? "npx.cmd" : cmd;
  log(`$ ${executable} ${args.join(" ")}`);
  return new Promise((resolvePromise) => {
    const child = spawn(executable, args, {
      cwd,
      env: { ...process.env, ...env },
      shell: process.platform === "win32",
      stdio: ["inherit", "pipe", "pipe"],
    });
    const tail = [];
    const pushChunk = (stream, chunk) => {
      stream.write(chunk);
      tail.push(chunk.toString("utf8"));
      if (tail.length > 60) tail.shift();
    };
    child.stdout.on("data", (chunk) => pushChunk(process.stdout, chunk));
    child.stderr.on("data", (chunk) => pushChunk(process.stderr, chunk));
    child.on("close", (code) => {
      resolvePromise({ status: code ?? 1, output: tail.join("") });
    });
  });
}

function verifyMacOsDmgSmoke(outDir) {
  if (process.platform !== "darwin") return;
  const dmgName = readdirSync(outDir).find((name) => name.endsWith(".dmg"));
  if (!dmgName) {
    fail(`no .dmg artifact found in ${outDir} for smoke check`);
  }
  const dmgPath = join(outDir, dmgName);
  const mountPoint = mkdtempSync(join(tmpdir(), "orlaya-dmg-smoke-"));
  log(`smoke-checking ${dmgPath}`);
  let diskDevice = "";

  try {
    const attachOut = execFileSync(
      "hdiutil",
      ["attach", "-nobrowse", "-readonly", "-mountpoint", mountPoint, dmgPath],
      { encoding: "utf8" },
    );
    const deviceLine = attachOut
      .trim()
      .split(/\r?\n/)
      .find((line) => line.startsWith("/dev/disk"));
    diskDevice = deviceLine ? deviceLine.split(/\s+/)[0] : "";

    const appName = readdirSync(mountPoint).find((name) => name.endsWith(".app"));
    if (!appName) {
      fail(`no .app bundle found inside ${mountPoint}`);
    }
    const appPath = join(mountPoint, appName);
    const sidecarPath = join(appPath, "Contents", "MacOS", "orlaya-node");
    const serverPath = join(appPath, "Contents", "Resources", "gateway", "custom-server.js");
    const binaryPath = join(appPath, "Contents", "MacOS", "Orlaya");
    const plistPath = join(appPath, "Contents", "Info.plist");

    if (!existsSync(sidecarPath)) fail(`missing sidecar binary: ${sidecarPath}`);
    if (!existsSync(serverPath)) fail(`missing gateway entry: ${serverPath}`);

    execFileSync("codesign", ["--verify", "--deep", "--strict", appPath], { stdio: "inherit" });
    const minSys = execFileSync("defaults", ["read", plistPath, "LSMinimumSystemVersion"], {
      encoding: "utf8",
    }).trim();
    if (minSys !== "13.0") {
      fail(`unexpected LSMinimumSystemVersion=${minSys}, expected 13.0`);
    }

    // Release binaries must strip #[cfg(debug_assertions)] test hooks completely
    const mainBinaryBytes = readFileSync(binaryPath);
    if (mainBinaryBytes.includes(Buffer.from("ORLAYA_SHELL_SELFTEST", "utf8"))) {
      fail("release binary unexpectedly contains ORLAYA_SHELL_SELFTEST");
    }
    log(`smoke check passed (${appName}, LSMinimumSystemVersion=${minSys})`);
  } finally {
    if (diskDevice) {
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          execFileSync("hdiutil", ["detach", diskDevice], { stdio: "ignore" });
          break;
        } catch {
          if (attempt === 3) {
            log(`warning: failed to detach ${diskDevice} cleanly; please eject it manually`);
          } else {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1000);
          }
        }
      }
    }
    rmSync(mountPoint, { recursive: true, force: true });
  }
}

async function main() {
  const argv = process.argv.slice(2);
  const triple = argOf(argv, "--target") ?? defaultTriple();
  const bundles = argOf(argv, "--bundles") ?? defaultBundles();
  const outDir = resolve(argOf(argv, "--out") ?? join(SHELL_ROOT, "artifacts"));
  const skipGateway = argv.includes("--skip-gateway");
  const skipSmoke = argv.includes("--skip-smoke");
  const smokeOnly = argv.includes("--smoke-only");
  if (smokeOnly) {
    verifyMacOsDmgSmoke(outDir);
    return;
  }
  const cargoTargetDir = resolveCargoTargetDir();
  const bundleDir = join(cargoTargetDir, triple, "release", "bundle");

  log(`target=${triple}, bundles=${bundles}, cargoTargetDir=${cargoTargetDir}`);
  ensureNoConflictingMount();
  cleanupMacOsTempDmgs(bundleDir);

  if (!skipGateway) {
    const gatewayArgs = [join(REPO_ROOT, "tools", "build-server.mjs")];
    if (argv.includes("--force-install")) gatewayArgs.push("--force-install");
    if (argv.includes("--skip-install")) gatewayArgs.push("--skip-install");
    runSync("node", gatewayArgs, { cwd: REPO_ROOT });
  }

  const tauriArgs = ["tauri", "build", "--target", triple, "--bundles", bundles, "--ci", "--verbose"];
  let buildResult = await runStreaming("npx", tauriArgs);
  if (
    buildResult.status !== 0 &&
    process.platform === "darwin" &&
    buildResult.output.includes("bundle_dmg.sh")
  ) {
    // Retry once when macOS Finder AppleScript hits transient -1728 timing races after DMG mount
    log("bundle_dmg.sh failed; cleaning temporary dmg and retrying once");
    cleanupMacOsTempDmgs(bundleDir);
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 2000));
    buildResult = await runStreaming("npx", tauriArgs);
  }
  if (buildResult.status !== 0) {
    process.exit(buildResult.status);
  }

  runSync("node", [join(HERE, "pack-artifacts.mjs"), "--target", triple, "--out", outDir]);
  runSync("node", [
    join(HERE, "pack-artifacts.mjs"),
    "--verify",
    "--target",
    triple,
    "--out",
    outDir,
  ]);

  if (!skipSmoke) {
    verifyMacOsDmgSmoke(outDir);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
