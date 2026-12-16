// Registry parity guard: every route file under src/server/routes must appear
// in the generated explicit registry (src/server/routes/registry.ts). Without
// this, adding a route file would silently serve 404s from the gateway.
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname, resolve } from "node:path";
import { ROUTE_REGISTRATIONS } from "../../src/server/routes/registry.js";
import { Router } from "../../src/server/router.js";

const TESTS_DIR = resolve(__dirname);
const REPO_ROOT = resolve(TESTS_DIR, "..", "..");
const APP_DIR = join(REPO_ROOT, "src", "server", "routes");

function walk(dir, out = []) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

function urlFromRouteDir(relDir) {
  const segs = relDir.split(/[\\/]/).filter((s) => s && !/^\(.*\)$/.test(s));
  return "/" + segs.join("/");
}

describe("route registry parity", () => {
  const routeFiles = walk(APP_DIR).filter((f) => /route\.(ts|tsx)$/.test(f));

  it("covers every route file in src/server/routes", () => {
    const registered = new Set(ROUTE_REGISTRATIONS.map((r) => r.pattern));
    const missing = routeFiles
      .map((f) => urlFromRouteDir(f.slice(APP_DIR.length + 1, -"/route.ts".length).replace(/\.tsx$/, "")))
      .filter((url) => !registered.has(url));
    expect(missing).toEqual([]);
  });

  it("has no duplicate patterns", () => {
    const patterns = ROUTE_REGISTRATIONS.map((r) => r.pattern);
    expect(patterns).toHaveLength(new Set(patterns).size);
  });

  it("registers at least the full baseline surface", () => {
    expect(ROUTE_REGISTRATIONS.length).toBeGreaterThanOrEqual(150);
  });

  it("removes the deprecated route /api/translator/translate", () => {
    const path = "/api/translator/translate";
    const router = new Router(ROUTE_REGISTRATIONS);
    expect(ROUTE_REGISTRATIONS.some((route) => route.pattern === path)).toBe(false);
    expect(router.match(path)).toBeNull();
  });

  it.each(["cloudflare", "vercel", "deno", "netlify"])("removes the %s relay deployment endpoint", (provider) => {
    const path = `/api/proxy-pools/${provider}-deploy`;
    const router = new Router(ROUTE_REGISTRATIONS);
    expect(ROUTE_REGISTRATIONS.some((route) => route.pattern === path)).toBe(false);
    expect(router.match(path)?.registration.methods).not.toContain("POST");
  });

  it("resolves dynamic specificity like the legacy runtime", () => {
    const router = new Router(ROUTE_REGISTRATIONS);
    // Static beats dynamic: /api/v1/models/info must not be swallowed by the
    // /api/v1/models/[...model] catchall.
    expect(router.match("/api/v1/models/info")?.registration.pattern).toBe("/api/v1/models/info");
    expect(router.match("/api/v1/models/gemini-2.5")?.registration.pattern).toBe("/api/v1/models/[...model]");
    // Static beats parameterized.
    expect(router.match("/api/oauth/codex/bulk-import")?.registration.pattern).toBe("/api/oauth/codex/bulk-import");
    expect(router.match("/api/oauth/gitlab/pat")?.registration.pattern).toBe("/api/oauth/gitlab/pat");
    expect(router.match("/api/oauth/whatever/here")?.registration.pattern).toBe("/api/oauth/[provider]/[action]");
    // Catchall needs at least one segment.
    expect(router.match("/api/v1beta/models")?.registration.pattern).toBe("/api/v1beta/models");
    expect(router.match("/api/v1beta/models/gemini:generate")?.registration.pattern).toBe("/api/v1beta/models/[...path]");
  });
});
