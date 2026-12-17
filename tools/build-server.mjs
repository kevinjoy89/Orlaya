#!/usr/bin/env node
// Build the embedded gateway payload (no web framework).
//
// Pipeline: install deps -> vite build (panel) -> tools/build-candidate.mjs
// assembles build/gateway/server (gateway.mjs bundle + custom-server.js entry
// + panel/ + public/ + engine/dlp build + runtime node_modules).
import { execFileSync } from "node:child_process";
import {
  existsSync,
  rmSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SHELL_ROOT = join(REPO_ROOT, "desktop-tauri");
const OUT = join(REPO_ROOT, "build", "gateway", "server");
const PANEL_DIST = join(REPO_ROOT, "build", "panel", "dist");
const REQUIRED_NODE_PACKAGES = ["vite", "esbuild"];

function log(msg) {
  console.log(`[build-server] ${msg}`);
}

function run(cmd, args, { env } = {}) {
  log(`$ ${cmd} ${args.join(" ")}`);
  const executable = process.platform === "win32" && cmd === "npm" ? "npm.cmd" : cmd;
  execFileSync(executable, args, {
    cwd: REPO_ROOT,
    stdio: "inherit",
    env: { ...process.env, ...env },
    shell: process.platform === "win32",
  });
}

function assertDir(p, what) {
  if (!existsSync(p)) {
    console.error(`[build-server] missing ${what}: ${p}`);
    process.exit(1);
  }
}

/**
 * Determine whether root npm install can be safely skipped when dependencies are already staged
 *
 * @param {string} [repoRoot] Repository root path
 * @param {string[]} [argv] CLI arguments
 * @param {Record<string, string | undefined>} [env] Environment variables
 * @return {{ skip: boolean, reason: string }} Decision and human-readable reason
 */
export function shouldSkipNpmInstall(
  repoRoot = REPO_ROOT,
  argv = process.argv.slice(2),
  env = process.env,
) {
  if (argv.includes("--force-install")) {
    return { skip: false, reason: "forced via --force-install" };
  }
  if (argv.includes("--skip-install") || env.ORLAYA_SKIP_NPM_INSTALL === "1") {
    return { skip: true, reason: "requested via flag or env" };
  }
  const pkgPath = join(repoRoot, "package.json");
  const stampPath = join(repoRoot, "node_modules", ".package-lock.json");
  if (!existsSync(pkgPath) || !existsSync(stampPath)) {
    return { skip: false, reason: "missing node_modules install stamp" };
  }
  const missingPkg = REQUIRED_NODE_PACKAGES.find(
    (name) => !existsSync(join(repoRoot, "node_modules", name, "package.json")),
  );
  if (missingPkg) {
    return { skip: false, reason: `missing dependency ${missingPkg}` };
  }
  if (statSync(pkgPath).mtimeMs > statSync(stampPath).mtimeMs) {
    return { skip: false, reason: "package.json is newer than node_modules stamp" };
  }
  return { skip: true, reason: "node_modules is up to date with package.json" };
}

function main() {
  // Product version source of truth = desktop-tauri/package.json (ADR-0004).
  // It is injected into the panel bundle at build time via ORLAYA_APP_VERSION.
  let APP_VERSION;
  try {
    APP_VERSION = JSON.parse(
      readFileSync(join(SHELL_ROOT, "package.json"), "utf8"),
    ).version;
  } catch (err) {
    console.error(`[build-server] cannot read desktop-tauri/package.json version: ${err.message}`);
    process.exit(1);
  }

  // 1. Dependencies (idempotent). Build tooling lives in devDependencies and the
  //    host may run with NODE_ENV=production, so include dev explicitly.
  const installDecision = shouldSkipNpmInstall();
  if (installDecision.skip) {
    log(`skipping npm install (${installDecision.reason})`);
  } else {
    run("npm", ["install", "--include=dev", "--no-audit", "--no-fund"], {
      env: { NODE_ENV: "" },
    });
  }

  // 2. Panel build. ORLAYA_APP_VERSION is inlined into the client bundle
  //    (source of truth: desktop-tauri/package.json, ADR-0004).
  log(`injecting ORLAYA_APP_VERSION=${APP_VERSION}`);
  run("npx", ["vite", "build"], {
    env: { ORLAYA_APP_VERSION: APP_VERSION },
  });
  assertDir(join(PANEL_DIST, "index.html"), "panel build output");
  assertDir(join(PANEL_DIST, "quick-panel.html"), "quick panel build output");

  // 3. Gateway payload assembly (esbuild bundle + assets + runtime packages).
  //    The candidate assembler refuses unsafe output dirs and verifies the panel
  //    build exists before staging.
  run("node", ["tools/build-candidate.mjs", "--out", "build/gateway/server"]);

  // 4. Payload self-checks.
  for (const [p, what] of [
    [join(OUT, "custom-server.js"), "custom-server.js (shell entry)"],
    [join(OUT, "gateway.mjs"), "gateway.mjs (bundled runtime)"],
    [join(OUT, "panel", "index.html"), "panel/index.html"],
    [join(OUT, "public"), "public"],
    [join(OUT, "engine", "dlp", "dlp_rules.yaml"), "engine/dlp/dlp_rules.yaml"],
  ]) {
    assertDir(p, what);
  }

  // 5. Security guards: no .env (public placeholder secrets must never ship) and
  //    no better-sqlite3 native module (dev-machine ABI; the packaged runtime
  //    uses the built-in node:sqlite adapter).
  for (const name of readdirSync(OUT)) {
    if (name === ".env" || name.startsWith(".env.")) {
      console.error(`[build-server] payload still contains ${name}`);
      process.exit(1);
    }
  }
  const nativeSqlite = join(OUT, "node_modules", "better-sqlite3");
  if (existsSync(nativeSqlite)) {
    rmSync(nativeSqlite, { recursive: true, force: true });
    log("removed better-sqlite3 (native ABI mismatch; runtime uses node:sqlite)");
  }
  // 6. CSS integrity guard: utility classes used by the settings panel must
  //    exist in the built panel stylesheet. Same failure mode the legacy build
  //    guarded against: a stale Tailwind cache produces a half-broken UI with
  //    zero build errors.
  const CSS_MARKERS = [
    "divide-border-subtle", // row divider color (the "white lines" incident symptom)
    "bg-bg-alt/60", // sidebar background
    "text-text-subtle", // secondary text
    "rounded-[12px]", // arbitrary value: card radius
    "h-[560px]", // arbitrary value: settings panel fixed height
  ];
  const cssDir = join(PANEL_DIST, "assets");
  assertDir(cssDir, "panel assets dir");
  let builtCss = "";
  for (const name of readdirSync(cssDir)) {
    if (name.endsWith(".css")) {
      builtCss += readFileSync(join(cssDir, name), "utf8");
    }
  }
  // Selectors escape `[` and `/` as `\[` `\/`; compare against the unescaped form.
  const missingCss = CSS_MARKERS.filter(
    (m) => !builtCss.replace(/\\/g, "").includes(m),
  );
  if (missingCss.length > 0) {
    console.error(
      `[build-server] panel CSS is missing settings-panel classes: ${missingCss.join(", ")}\n` +
        "  This is almost always a stale Tailwind cache: the build does not fail but the UI breaks.\n" +
        "  Fix: rm -rf build/panel, then rerun npm run gateway:build",
    );
    process.exit(1);
  }

  log(`payload ready at ${OUT}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
