#!/usr/bin/env node
/**
 * Stage the pinned, verified Node.js binary under the Tauri `externalBin`
 * name the shell expects (`orlaya-node`).
 *
 * Tauri behavior (verified):
 *   - `bundle.externalBin` holds the base name without the target triple
 *     (`binaries/orlaya-node`); Tauri appends `-<target-triple>[.exe]`.
 *   - A single build resolves only the current target's copy and hard-fails
 *     with ResourcePathNotFound when it is missing.
 *   - In dev, `sidecar()` resolves `target[/<triple>]/debug/orlaya-node[.exe]`,
 *     so the script stages into both `src-tauri/binaries/` (bundling) and the
 *     target dir (dev).
 *
 * Hard constraints: no fallbacks — no PATH lookup, no latest, no system node,
 * no `|| true`, no downgrading hash verification to a warning. An unknown
 * triple exits 1.
 *
 * Usage:
 *   node scripts/stage-sidecar.mjs [--target <triple>] [--scope bin|target|both]
 */
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const SHELL_ROOT = resolve(HERE, "..");
const SRC_TAURI = join(SHELL_ROOT, "src-tauri");
const REPO_ROOT = resolve(SHELL_ROOT, "..");
const PIN_JSON = join(REPO_ROOT, "tools", "node-pin.json");
const VERIFY = join(REPO_ROOT, "tools", "verify-node-pin.mjs");

const argv = process.argv.slice(2);
// Accept both "--name value" and "--name=value"; bare "--name" keeps the fallback
// (previously the equals form was silently ignored and fell back to the host triple)
const argOf = (name, fallback) => {
  const i = argv.indexOf(name);
  if (i !== -1 && argv[i + 1]) return argv[i + 1];
  const eq = argv.find((a) => a.startsWith(`${name}=`));
  return eq !== undefined ? eq.slice(name.length + 1) : fallback;
};

/** Target triple -> node-pin.json platform key. Unknown triples fail; no guessing. */
const TRIPLE_TO_PIN_KEY = {
  "aarch64-apple-darwin": "darwin-arm64",
  "x86_64-apple-darwin": "darwin-x64",
  "x86_64-pc-windows-msvc": "win32-x64",
  "aarch64-pc-windows-msvc": "win32-arm64",
  "x86_64-unknown-linux-gnu": "linux-x64",
  "aarch64-unknown-linux-gnu": "linux-arm64",
};

/** Host triple: prefer the Tauri hook env, then rustc, then platform inference. */
function hostTriple() {
  const fromTauri = process.env.TAURI_ENV_TARGET_TRIPLE;
  if (fromTauri) return fromTauri;
  try {
    const out = execFileSync("rustc", ["-vV"], { encoding: "utf8" });
    const m = out.match(/^host:\s*(\S+)$/m);
    if (m) return m[1];
  } catch {
    /* rustc unavailable -> infer below */
  }
  const arch = process.arch === "arm64" ? "aarch64" : "x86_64";
  if (process.platform === "darwin") return `${arch}-apple-darwin`;
  if (process.platform === "win32") return `${arch}-pc-windows-msvc`;
  return `${arch}-unknown-linux-gnu`;
}

function stagedShaPath(dest) {
  return `${dest}.sha256`;
}

/** Skip re-download when the staged copy matches its recorded hash and version. */
function alreadyStaged(dest, pinVersion, allowLocal = false) {
  if (!existsSync(dest)) return false;
  if (!existsSync(stagedShaPath(dest))) return false;
  try {
    const recorded = readFileSync(stagedShaPath(dest), "utf8").trim();
    const actual = createHash("sha256").update(readFileSync(dest)).digest("hex");
    if (recorded !== actual) return false;
    const v = execFileSync(dest, ["--version"], { encoding: "utf8" }).trim();
    if (v === `v${pinVersion}`) return true;
    if (allowLocal) {
      const pinMajor = String(pinVersion).split(".")[0];
      return v.startsWith(`v${pinMajor}.`);
    }
    return false;
  } catch {
    return false;
  }
}

/** Extract the archive: tar.gz via tar, zip via unzip/bsdtar/PowerShell. */
function extractArchive(archive, destDir) {
  const isZip = archive.endsWith(".zip");
  const attempts = isZip
    ? [
        ["unzip", ["-o", "-q", archive, "-d", destDir]],
        ["tar", ["-xf", archive, "-C", destDir]],
      ]
    : [
        ["tar", ["-xzf", archive, "-C", destDir]],
      ];
  if (process.platform === "win32") {
    attempts.push([
      "powershell",
      ["-NoProfile", "-Command", `Expand-Archive -Force -Path '${archive}' -DestinationPath '${destDir}'`],
    ]);
  }
  const failures = [];
  for (const [cmd, args] of attempts) {
    try {
      execFileSync(cmd, args, { stdio: "ignore" });
      return cmd;
    } catch (e) {
      failures.push(`${cmd}: ${e.code || e.message}`);
    }
  }
  throw new Error(`extraction failed (tried ${attempts.map((a) => a[0]).join(", ")}): ${failures.join(" | ")}`);
}

/** Locate the node executable inside the extracted distribution. */
function findNodeBinary(dir) {
  const want = process.platform === "win32" ? "node.exe" : "node";
  const hits = [];
  const walk = (d, depth) => {
    if (depth > 4) return;
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, entry.name);
      if (entry.isDirectory()) walk(p, depth + 1);
      else if (entry.name === want) hits.push(p);
    }
  };
  walk(dir, 0);
  if (!hits.length) throw new Error(`node executable not found in extracted archive (${want})`);
  // Prefer the shallowest hit: <archive-root>/bin/node (unix) or node.exe (win).
  hits.sort((a, b) => a.split(/[\\/]/).length - b.split(/[\\/]/).length);
  return hits[0];
}

// ------------------------------------------------------------------ main

const triple = argOf("--target", hostTriple());
const scope = argOf("--scope", "both");
// An unknown scope used to leave targets empty and let the idempotency gate
// (every() on an empty array) fake a success exit without staging anything
if (!["bin", "target", "both"].includes(scope)) {
  console.error(`[stage] invalid --scope "${scope}" (expected bin | target | both)`);
  process.exit(1);
}
const allowLocal = argv.includes("--allow-local") || process.env.ORLAYA_USE_LOCAL_NODE === "1";
const pinKey = TRIPLE_TO_PIN_KEY[triple];
if (!pinKey) {
  console.error(`[stage] triple ${triple} is not registered — add it to this script and to node-pin.json`);
  process.exit(1);
}

const pin = JSON.parse(execFileSync("node", ["-p", `JSON.stringify(require(${JSON.stringify(PIN_JSON)}))`], { encoding: "utf8" }));
const entry = pin.artifacts[pinKey];
if (!entry) {
  console.error(`[stage] node-pin.json has no platform key ${pinKey}`);
  process.exit(1);
}

const exeSuffix = process.platform === "win32" ? ".exe" : "";
const stagedName = `orlaya-node-${triple}${exeSuffix}`;

const targets = [];
if (scope === "bin" || scope === "both") {
  const binDir = join(SRC_TAURI, "binaries");
  mkdirSync(binDir, { recursive: true });
  targets.push(join(binDir, stagedName));
}
if (scope === "target" || scope === "both") {
  // Dev mode: sidecar() resolves target[/<triple>]/debug/orlaya-node[.exe].
  // With an explicit --target the dir carries the triple.
  const devDir = argv.includes("--target")
    ? join(SRC_TAURI, "target", triple, "debug")
    : join(SRC_TAURI, "target", "debug");
  mkdirSync(devDir, { recursive: true });
  targets.push(join(devDir, `orlaya-node${exeSuffix}`));
}

console.log(`[stage] target triple ${triple} -> pin key ${pinKey}`);
console.log(`[stage] pinned Node ${pin.version} / ${entry.asset}`);
console.log(`[stage] expected SHA-256 ${entry.sha256}${entry.verified ? " (verified on this platform)" : " (not verified on this platform yet; verifying now)"}`);

if (targets.length === 0) {
  console.error("[stage] no staging targets resolved - refusing to fake an idempotent success");
  process.exit(1);
}
if (targets.every((t) => alreadyStaged(t, pin.version, allowLocal))) {
  console.log(`[stage] all targets staged with matching hash and version, skipping download (idempotent)`);
  for (const t of targets) console.log(`[stage]   ${t}`);
  process.exit(0);
}

// In local dev (--allow-local), prefer the host node binary when its major version matches the pin.
// Write a tiny exec wrapper on POSIX so dynamically linked installs (e.g. Homebrew @rpath/libnode.*.dylib) still resolve their dylibs.
const pinMajor = String(pin.version).split(".")[0];
if (allowLocal && triple === hostTriple() && process.version.startsWith(`v${pinMajor}.`)) {
  const localBin = process.execPath;
  console.log(`[stage] using local Node ${process.version} (${localBin})`);
  if (process.platform === "win32") {
    const localHash = createHash("sha256").update(readFileSync(localBin)).digest("hex");
    for (const dest of targets) {
      copyFileSync(localBin, dest);
      writeFileSync(stagedShaPath(dest), `${localHash}\n`);
      console.log(`[stage] staged ${dest} (${(statSync(dest).size / 1048576).toFixed(1)} MiB, sha256=${localHash.slice(0, 16)}...)`);
    }
  } else {
    const wrapper = `#!/bin/sh\nexec "${localBin}" "$@"\n`;
    const wrapperHash = createHash("sha256").update(wrapper).digest("hex");
    for (const dest of targets) {
      writeFileSync(dest, wrapper, { mode: 0o755 });
      chmodSync(dest, 0o755);
      writeFileSync(stagedShaPath(dest), `${wrapperHash}\n`);
      console.log(`[stage] staged local wrapper ${dest} -> ${localBin}`);
    }
  }
  console.log(`[stage] done: local Node ${process.version} / ${pinKey} / ${targets.length} target(s)`);
  process.exit(0);
}

const workDir = mkdtempSync(join(tmpdir(), "orlaya-stage-node-"));
try {
  // 1. Download + hash verification (mismatch exits inside the verifier).
  const archive = join(workDir, entry.asset);
  console.log(`[stage] downloading and verifying via verify-node-pin.mjs...`);
  execFileSync("node", [VERIFY, "--platform", pinKey, "--download", "--out", archive], { stdio: "inherit" });

  // 2. Extract.
  const unzipped = join(workDir, "unzipped");
  mkdirSync(unzipped, { recursive: true });
  const tool = extractArchive(archive, unzipped);
  const nodeBin = findNodeBinary(unzipped);
  console.log(`[stage] extracted (${tool}) -> ${nodeBin}`);

  // 3. Version assertion: node prints with a v prefix.
  const versionOut = execFileSync(nodeBin, ["--version"], { encoding: "utf8" }).trim();
  if (versionOut !== `v${pin.version}`) {
    console.error(`[stage] version mismatch: expected v${pin.version}, got ${versionOut}`);
    process.exit(1);
  }
  console.log(`[stage] version assertion passed: node ${versionOut}`);

  // 4. Stage; record the staged binary's hash for idempotency.
  const binHash = createHash("sha256").update(readFileSync(nodeBin)).digest("hex");
  for (const dest of targets) {
    copyFileSync(nodeBin, dest);
    if (process.platform !== "win32") chmodSync(dest, 0o755);
    writeFileSync(stagedShaPath(dest), `${binHash}\n`);
    console.log(`[stage] staged ${dest} (${(statSync(dest).size / 1048576).toFixed(1)} MiB, sha256=${binHash.slice(0, 16)}...)`);
  }
  console.log(`[stage] done: Node ${versionOut} / ${pinKey} / ${targets.length} target(s)`);
} finally {
  rmSync(workDir, { recursive: true, force: true });
}
