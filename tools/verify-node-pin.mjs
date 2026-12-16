#!/usr/bin/env node
/**
 * Verify the pinned Node.js sidecar artifact (tools/node-pin.json).
 *
 * Usage:
 *   node tools/verify-node-pin.mjs --file <archive>        # verify a local archive
 *   node tools/verify-node-pin.mjs --download              # download and verify (network)
 *   node tools/verify-node-pin.mjs --download --out <path> # download to a specific path
 *   node tools/verify-node-pin.mjs --list                  # print the pin table
 *
 * Any mismatch exits 1 — the build must abort rather than fall back to the
 * system PATH or another version.
 */
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, readFileSync, statSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { resolve, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PIN = JSON.parse(readFileSync(resolve(HERE, "node-pin.json"), "utf8"));

const argv = process.argv.slice(2);
function argOf(name, fallback) {
  const i = argv.indexOf(name);
  return i !== -1 && argv[i + 1] ? argv[i + 1] : fallback;
}

function platformKey() {
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  if (process.platform === "darwin") return `darwin-${arch}`;
  if (process.platform === "win32") return `win32-${arch}`;
  return `linux-${arch}`;
}

function url(template, asset) {
  return template.replace("{version}", PIN.version).replace("{asset}", asset);
}

if (argv.includes("--list")) {
  console.log(`Node ${PIN.version}`);
  for (const [key, a] of Object.entries(PIN.artifacts)) {
    console.log(`  ${key.padEnd(14)} ${a.asset.padEnd(34)} ${a.sha256}  ${a.verified ? "verified" : "not verified on this machine yet"}`);
  }
  process.exit(0);
}

const key = argOf("--platform", platformKey());
const entry = PIN.artifacts[key];
if (!entry) {
  console.error(`[pin] unsupported target platform: ${key}`);
  process.exit(2);
}

async function sha256Of(path) {
  const hash = createHash("sha256");
  const stream = Readable.from(await readFile(path));
  for await (const chunk of stream) hash.update(chunk);
  return hash.digest("hex");
}

function check(actual, label) {
  const ok = actual === entry.sha256;
  console.log(`[pin] Node ${PIN.version} / ${key} / ${basename(entry.asset)}`);
  console.log(`[pin]   expected ${entry.sha256}`);
  console.log(`[pin]   actual   ${actual}  (${label})`);
  console.log(`[pin]   ${ok ? "OK — hash matches" : "MISMATCH — build must abort, no fallback to system PATH"}`);
  return ok;
}

if (argv.includes("--download")) {
  const out = resolve(argOf("--out", resolve(process.cwd(), entry.asset)));
  const u = url(PIN.releaseUrlTemplate, entry.asset);
  console.log(`[pin] downloading ${u}`);
  const res = await fetch(u, { redirect: "follow" });
  if (!res.ok) {
    console.error(`[pin] download failed: HTTP ${res.status}`);
    process.exit(1);
  }
  await pipeline(Readable.fromWeb(res.body), createWriteStream(out));
  const size = statSync(out).size;
  console.log(`[pin] saved ${out} (${size} bytes)`);
  if (entry.bytes && size !== entry.bytes) {
    console.error(`[pin] byte size mismatch: expected ${entry.bytes}, got ${size}`);
    process.exit(1);
  }
  process.exit(check(await sha256Of(out), out) ? 0 : 1);
}

const file = argOf("--file", null);
if (!file) {
  console.error("usage: --file <archive> | --download [--out <path>] | --list");
  process.exit(2);
}
if (!existsSync(file)) {
  console.error(`[pin] file not found: ${file}`);
  process.exit(1);
}
process.exit(check(await sha256Of(file), file) ? 0 : 1);
