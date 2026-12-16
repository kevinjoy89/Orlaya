import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";

// Regression guard for the Windows xAI/Grok token refresh failure.
//
// `open` computes its own directory from `import.meta.url`. When it is bundled, webpack
// replaces that with the BUILD machine's absolute path as a string literal, so a release
// built on macOS ships `fileURLToPath("file:///Users/.../open/index.js")`. On Windows that
// throws ERR_INVALID_FILE_URL_PATH ("File URL path must be absolute" — no drive letter) at
// module scope, which kills every importer. `refreshXaiToken` imports the xAI OAuth
// service, which imports `open`, so no Grok refresh could ever reach auth.x.ai on Windows.
//
// Keeping the package external preserves the real `import.meta.url` at runtime.
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("open must not be bundled into the server build", () => {
  const config = readFileSync(path.join(repoRoot, "tools", "build-candidate.mjs"), "utf8");

  it("is declared external in the gateway bundle", () => {
    const match = config.match(/const EXTERNAL = \[([^\]]*)\]/);
    expect(match, "EXTERNAL list not found in build-candidate.mjs").toBeTruthy();
    const packages = match[1].split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    expect(packages).toContain("open");
  });

  it("and is actually copied into the assembled payload", () => {
    const script = readFileSync(path.join(repoRoot, "tools", "build-candidate.mjs"), "utf8");
    const match = script.match(/copyPackageClosure\(\[([^\]]*)\]/);
    expect(match, "copyPackageClosure package list not found in build-candidate.mjs").toBeTruthy();
    const packages = match[1].split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    expect(packages).toContain("open");
    expect(packages).not.toContain("sql.js");
  });

  it("stays a runtime dependency so the standalone output can resolve it", async () => {
    const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf8"));
    expect(pkg.dependencies?.open).toBeTruthy();
  });

  it("resolves its own directory from import.meta.url, which is why it must stay external", async () => {
    const entry = path.join(repoRoot, "node_modules", "open", "index.js");
    const source = readFileSync(entry, "utf8");
    expect(source).toMatch(/import\.meta\.url/);
  });

  it("keeps sql.js lazily imported so esbuild does not hoist it to gateway.mjs top level", () => {
    const adapterPath = path.join(repoRoot, "src", "lib", "db", "adapters", "sqljsAdapter.ts");
    const source = readFileSync(adapterPath, "utf8");
    expect(source).not.toMatch(/^\s*import\s+.+\s+from\s+["']sql\.js["']/m);
    expect(source).toMatch(/await\s+import\(\s*["']sql\.js["']\s*\)/);
  });
});
