#!/usr/bin/env node
/**
 * Assemble the framework-free candidate gateway payload.
 *
 * Output: build/candidate/server/ containing
 *   gateway.mjs        esbuild bundle of src/server/main.ts (runStandalone entry)
 *   custom-server.js   CJS wrapper the shell already knows how to spawn
 *   public/            static assets (same files the legacy payload served)
 *   engine/dlp/      DLP rules copied verbatim
 *   node_modules/      runtime-resolved packages (open,
 *                      @aws-sdk closure)
 *
 * The payload must boot with no source tree and no root node_modules next to
 * it under the pinned Node.js runtime. Validation stages run it from
 * build/candidate/server with the same env contract as the shell.
 */
import { build } from "esbuild";
import { cpSync, existsSync, mkdirSync, rmSync, statSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve, dirname, relative } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const OUT = resolve(REPO_ROOT, process.argv.includes("--out")
  ? process.argv[process.argv.indexOf("--out") + 1]
  : "build/candidate/server");
const OUT_PREFIX = OUT.endsWith("/") ? OUT : OUT + "/";

if (OUT === REPO_ROOT || REPO_ROOT.startsWith(OUT_PREFIX)) {
  console.error("[candidate] refusing unsafe output directory");
  process.exit(1);
}

// ---------------------------------------------------------------- bundling

/**
 * Resolution plugin matching the project source aliases:
 * @/ -> src/, engine -> engine/, .js specifiers resolve to .ts/.tsx
 * sources, and directory imports fall back to index files.
 */
function resolveWithExtensions(basePath) {
  const candidates = [
    basePath,
    `${basePath}.ts`,
    `${basePath}.tsx`,
    `${basePath}.jsx`,
    `${basePath}.js`,
    `${basePath}.mjs`,
    `${basePath}.json`,
    join(basePath, "index.ts"),
    join(basePath, "index.tsx"),
    join(basePath, "index.js"),
  ];
  for (const candidate of candidates) {
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch { /* keep probing */ }
  }
  return null;
}

function orlayaResolvePlugin() {
  return {
    name: "orlaya-resolve",
    setup(build) {
      build.onResolve({ filter: /^@\/.*/ }, (args) => {
        const resolved = resolveWithExtensions(resolve(REPO_ROOT, "src", args.path.slice(2)));
        return resolved ? { path: resolved } : null;
      });
      build.onResolve({ filter: /^engine(\/.*)?$/ }, (args) => {
        const rel = args.path.slice("engine".length).replace(/^\//, "");
        const resolved = resolveWithExtensions(resolve(REPO_ROOT, "engine", rel || "index"));
        return resolved ? { path: resolved } : null;
      });
      // .js specifiers that only exist as .ts/.tsx sources (historical imports).
      build.onResolve({ filter: /\.js$/ }, (args) => {
        if (!args.path.startsWith(".") && !args.path.startsWith("/")) return null;
        const base = resolve(args.resolveDir, args.path);
        const resolved = resolveWithExtensions(base);
        return resolved && resolved !== base ? { path: resolved } : null;
      });
      // Directory imports resolve to their index module.
      build.onResolve({ filter: /.*/, namespace: "file" }, (args) => {
        if (!args.path.startsWith(".") && !args.path.startsWith("/")) return null;
        const base = resolve(args.resolveDir, args.path);
        if (existsSync(base) && statSync(base).isDirectory()) {
          for (const candidate of [join(base, "index.ts"), join(base, "index.tsx"), join(base, "index.js")]) {
            if (existsSync(candidate)) return { path: candidate };
          }
        }
        return null;
      });
    },
  };
}

// Runtime-resolved packages: kept external and copied into the payload.
// Pure-JS dependencies (jose, bcryptjs, marked, ...) are bundled instead, so
// the payload node_modules stays minimal.
const EXTERNAL = [
  "better-sqlite3",
  "sql.js",
  "open",
  "@aws-sdk/credential-providers",
];

async function bundleGateway() {
  const entry = resolve(REPO_ROOT, "src", "server", "main.ts");
  await build({
    entryPoints: [entry],
    outfile: join(OUT, "gateway.mjs"),
    bundle: true,
    platform: "node",
    target: "node26",
    format: "esm",
    sourcemap: process.env.ORLAYA_GATEWAY_SOURCEMAP === "1",
    minify: true,
    keepNames: true,
    external: EXTERNAL,
    plugins: [orlayaResolvePlugin()],
    banner: {
      // ESM output: define the CJS globals esbuild leaves unresolved. The
      // bundle carries top-level await (external-package interop), so Node
      // refuses ambiguous __dirname usage unless it is a real binding here.
      js: [
        "import { createRequire as __createRequire } from 'node:module';",
        "import { fileURLToPath as __fileURLToPath } from 'node:url';",
        "const require = __createRequire(import.meta.url);",
        "const __filename = __fileURLToPath(import.meta.url);",
        "const __dirname = __fileURLToPath(new URL('.', import.meta.url));",
      ].join("\n"),
    },
    logLevel: "warning",
  });
  console.log(`[candidate] gateway.mjs bundled (${(statSync(join(OUT, "gateway.mjs")).size / 1e6).toFixed(1)} MB)`);
}

// ---------------------------------------------------------------- payload

const CJS_ENTRY = `// Desktop-shell entry for the Orlaya gateway payload (no web framework).
// The Tauri shell spawns this file with --port <n> and injects the panel guard
// environment; the gateway refuses to run without it (same contract as before).
async function main() {
  if (process.env.ORLAYA_PANEL_GUARD !== "1" || !process.env.ORLAYA_PANEL_GUARD_TOKEN) {
    console.error("[Orlaya] gateway workload must be launched by the desktop shell (ORLAYA_PANEL_GUARD not injected).");
    console.error("[Orlaya] Use: npm --prefix desktop-tauri run dev");
    process.exit(1);
  }
  const gateway = await import("./gateway.mjs");
  await gateway.runStandalone(process.argv.slice(2));
}

main().catch((error) => {
  console.error("[Orlaya] gateway failed to start:", error?.stack || error);
  process.exit(1);
});
`;

/** Copy a package (and its transitive deps) from the root node_modules. */
function copyPackageClosure(names, outNodeModules) {
  const rootModules = join(REPO_ROOT, "node_modules");
  const seen = new Set();
  const missing = [];
  const queue = [...names];
  while (queue.length) {
    const name = queue.shift();
    if (seen.has(name)) continue;
    seen.add(name);
    const src = join(rootModules, name);
    if (!existsSync(src)) {
      missing.push(name);
      continue;
    }
    const dest = join(outNodeModules, name);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest, { recursive: true });
    const pkg = JSON.parse(readFileSync(join(src, "package.json"), "utf8"));
    for (const dep of Object.keys({ ...pkg.dependencies })) {
      queue.push(dep);
    }
  }
  return missing;
}

async function assemblePayload() {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(OUT, { recursive: true });

  await bundleGateway();

  // CJS entry the shell spawns.
  const { writeFileSync } = await import("node:fs");
  writeFileSync(join(OUT, "custom-server.js"), CJS_ENTRY);

  // Static assets served from public/ (favicon.ico included).
  cpSync(join(REPO_ROOT, "public"), join(OUT, "public"), { recursive: true });

  // Built panel (Vite output): index.html + hashed assets under assets/.
  const panelDist = resolve(REPO_ROOT, "build/panel/dist");
  if (!existsSync(join(panelDist, "index.html"))) {
    console.error("[candidate] panel build missing — run `npx vite build` first (tools/build-candidate does not run it implicitly)");
    process.exit(1);
  }
  cpSync(panelDist, join(OUT, "panel"), { recursive: true });

  // DLP rules are read at runtime from engine/dlp/ relative to the payload.
  cpSync(join(REPO_ROOT, "engine", "dlp"), join(OUT, "engine", "dlp"), { recursive: true });

  // Runtime-resolved packages for the bundled gateway.
  const outNodeModules = join(OUT, "node_modules");
  mkdirSync(outNodeModules, { recursive: true });
  const missing = copyPackageClosure(["open", "@aws-sdk/credential-providers"], outNodeModules);
  const optionalMissing = missing.filter((m) => m.startsWith("@aws-sdk") || m.startsWith("@aws") || m.startsWith("@smithy"));
  const hardMissing = missing.filter((m) => !optionalMissing.includes(m));
  if (hardMissing.length) {
    console.error(`[candidate] missing runtime packages: ${hardMissing.join(", ")}`);
    process.exit(1);
  }
  if (optionalMissing.length) {
    console.warn(`[candidate] optional AWS credential chain absent (Bedrock SSO will be unavailable): ${optionalMissing.join(", ")}`);
  }
  // better-sqlite3 is deliberately absent — same as the legacy payload guard.

  console.log(`[candidate] payload assembled at ${relative(REPO_ROOT, OUT)}`);
}

assemblePayload().catch((error) => {
  console.error("[candidate] build failed:", error?.stack || error);
  process.exit(1);
});
