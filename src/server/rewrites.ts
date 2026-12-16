// Port of the legacy rewrite list (and the twin logic that lived in
// custom-server.js). Order matters: /v1/v1/* wins over /v1/*, and /codex/*
// maps the whole path onto /api/v1/responses.
export interface RewriteRule {
  source: string;
  destination: string | ((pathname: string) => string);
}

export const REWRITE_RULES: RewriteRule[] = [
  { source: "/v1/v1/*", destination: "/api/v1/*" },
  { source: "/v1/v1", destination: "/api/v1" },
  { source: "/codex/*", destination: "/api/v1/responses" },
  { source: "/responses", destination: "/api/v1/responses" },
  { source: "/v1beta/*", destination: "/api/v1beta/*" },
  { source: "/v1beta", destination: "/api/v1beta" },
  { source: "/v1/*", destination: "/api/v1/*" },
  { source: "/v1", destination: "/api/v1" },
];

/**
 * Rewrite semantics shared with custom-server.js: /v1/v1/* before /v1/*;
 * /codex/* has no capture and maps the whole path onto /api/v1/responses.
 */
export function rewriteToAppPath(pathname) {
  if (pathname === "/v1/v1" || pathname.startsWith("/v1/v1/"))
    return "/api/v1" + pathname.slice("/v1/v1".length);
  if (pathname === "/codex" || pathname.startsWith("/codex/")) return "/api/v1/responses";
  if (pathname === "/responses") return "/api/v1/responses";
  if (pathname === "/v1" || pathname.startsWith("/v1/")) return "/api" + pathname;
  if (pathname === "/v1beta" || pathname.startsWith("/v1beta/")) return "/api" + pathname;
  return pathname;
}
