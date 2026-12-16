// The rewrite table is the list of paths that bypass the /api/ namespace, and
// the guard runs *before* the rewrite is applied. A rule that is declared but
// not implemented is a trap: whoever completes it later would route a
// non-/api path onto the public LLM surface, where the guard never sees it.
//
// The invariant: every declared source is implemented, and every rewritten
// target stays inside the public prefixes the guard knows about.
import { describe, it, expect } from "vitest";
import { REWRITE_RULES, rewriteToAppPath } from "../../src/server/rewrites.js";
import { GUARD_PATH_LISTS } from "../../src/server/guard.js";

/** Turn a source pattern ("/v1/*", "/responses") into a concrete path. */
function samplePath(source: string): string {
  if (source.endsWith("/*")) return `${source.slice(0, -2)}/sample`;
  return source;
}

describe("route rewrite rules", () => {
  it("implements every declared rule", () => {
    for (const rule of REWRITE_RULES) {
      const sample = samplePath(rule.source);
      expect(
        rewriteToAppPath(sample),
        `rewrite source "${rule.source}" is declared but rewriteToAppPath() leaves "${sample}" untouched`
      ).not.toBe(sample);
    }
  });

  it("rewrites every sample into the /api namespace", () => {
    for (const rule of REWRITE_RULES) {
      const rewritten = rewriteToAppPath(samplePath(rule.source));
      expect(rewritten.startsWith("/api/"), `${rule.source} rewrites to ${rewritten}`).toBe(true);
    }
  });

  it("keeps every rewritten target inside a public prefix the guard allows", () => {
    for (const rule of REWRITE_RULES) {
      const rewritten = rewriteToAppPath(samplePath(rule.source));
      const covered = GUARD_PATH_LISTS.PUBLIC_PREFIXES.some(
        (prefix) => rewritten === prefix || rewritten.startsWith(`${prefix}/`)
      );
      expect(covered, `${rule.source} rewrites to ${rewritten}, which no public prefix covers`).toBe(true);
    }
  });

  it("has no rule for a path that would bypass the guard", () => {
    // "/systemone" used to be declared here while rewriteToAppPath() never
    // implemented it, which left an unused alias pointing at the public LLM
    // surface. The rule is gone; the guard prefixes below must cover whatever
    // remains.
    expect(REWRITE_RULES.some((rule) => rule.source === "/systemone")).toBe(false);
    expect(GUARD_PATH_LISTS.PUBLIC_PREFIXES).toContain("/api/v1");
  });

  it("maps the documented aliases", () => {
    expect(rewriteToAppPath("/v1/chat/completions")).toBe("/api/v1/chat/completions");
    expect(rewriteToAppPath("/v1/v1/chat/completions")).toBe("/api/v1/chat/completions");
    expect(rewriteToAppPath("/codex/anything")).toBe("/api/v1/responses");
    expect(rewriteToAppPath("/responses")).toBe("/api/v1/responses");
    expect(rewriteToAppPath("/v1beta/models")).toBe("/api/v1beta/models");
  });
});
