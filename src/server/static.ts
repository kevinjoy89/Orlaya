// Static asset + panel HTML serving for the gateway process.
//
// public/ is served from the payload directory (images, fonts, favicon). Panel
// pages are served from panel/ when a built panel exists; while the panel is
// still under migration a minimal placeholder HTML keeps the page URLs and the
// guard chain working end to end. Registered page paths get the panel HTML;
// everything else 404s, mirroring the page allow-list.
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve, sep } from "node:path";

const MIME_BY_EXT = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json;charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".txt": "text/plain; charset=utf-8",
  ".xml": "application/xml",
  ".webmanifest": "application/manifest+json",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".map": "application/json",
  ".wasm": "application/wasm",
};

export interface StaticServingOptions {
  /** Payload directory that contains public/ and (optionally) panel/. */
  rootDir: string;
}

/** Apply the HTTP methods supported by static resources and panel pages. */
export function staticMethodResponse(method, body, init) {
  const normalizedMethod = String(method || "GET").toUpperCase();
  if (normalizedMethod === "GET") return new Response(body, init);
  if (normalizedMethod === "HEAD") return new Response(null, init);
  return new Response(null, {
    status: normalizedMethod === "OPTIONS" ? 204 : 405,
    headers: { allow: "GET, HEAD, OPTIONS" },
  });
}

/** Registered page paths that may fall back to the panel HTML shell. */
const PAGE_PATH_PATTERNS = [
  /^\/login$/,
  /^\/dashboard$/,
  /^\/dashboard\/[a-z-]+$/,
  /^\/dashboard\/providers\/[^/]+$/,
  // The quick panel is its own page so its window loads a smaller shell with a
  // dedicated, minimal IPC capability instead of the full dashboard bundle.
  /^\/quick-panel$/,
];

export function isPanelPagePath(pathname) {
  return PAGE_PATH_PATTERNS.some((re) => re.test(pathname));
}

/** Resolve a request path to a file inside `baseDir`, rejecting traversal. */
function safeJoin(baseDir, requestPath) {
  const rel = normalize(decodeURIComponent(requestPath)).replace(/^([/\\])+/, "");
  const abs = resolve(baseDir, rel);
  if (abs !== baseDir && !abs.startsWith(baseDir + sep)) return null;
  return abs;
}

async function tryReadFile(filePath) {
  try {
    const st = await stat(filePath);
    if (!st.isFile()) return null;
    return await readFile(filePath);
  } catch {
    return null;
  }
}

/** Serve a public/ asset. Returns null when the file does not exist. */
export async function servePublicAsset(options, pathname, method = "GET") {
  const filePath = safeJoin(join(options.rootDir, "public"), pathname);
  if (!filePath) return null;
  const body = await tryReadFile(filePath);
  if (!body) return null;
  return staticMethodResponse(method, new Uint8Array(body), {
    status: 200,
    headers: {
      "content-type": MIME_BY_EXT[extname(filePath).toLowerCase()] || "application/octet-stream",
      "cache-control": "public, max-age=0",
    },
  });
}

/** Serve the panel HTML shell for registered page paths. */
export async function servePanelPage(options, pathname, method = "GET") {
  if (!isPanelPagePath(pathname)) return null;
  const shellFile = pathname === "/quick-panel" ? "quick-panel.html" : "index.html";
  const shell = await tryReadFile(join(options.rootDir, "panel", shellFile));
  if (shell) {
    return staticMethodResponse(method, new Uint8Array(shell), {
      status: 200,
      headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
    });
  }
  // Panel not staged yet (migration in progress): minimal placeholder keeps
  // the page contract (URL, status, content-type) stable.
  return staticMethodResponse(method, placeholderHtml(pathname), {
    status: 200,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}

/** Serve panel build assets (panel/assets/*). Returns null when absent. */
export async function servePanelAsset(options, pathname, method = "GET") {
  if (!pathname.startsWith("/assets/") && !pathname.startsWith("/panel/")) return null;
  const rel = pathname.replace(/^\/panel\//, "/").replace(/^\/assets\//, "/assets/");
  const filePath = safeJoin(join(options.rootDir, "panel"), rel);
  if (!filePath) return null;
  const body = await tryReadFile(filePath);
  if (!body) return null;
  return staticMethodResponse(method, new Uint8Array(body), {
    status: 200,
    headers: {
      "content-type": MIME_BY_EXT[extname(filePath).toLowerCase()] || "application/octet-stream",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}

function placeholderHtml(pathname) {
  // The path only reaches here through the registered page-pattern allow-list,
  // but the [^/]+ tails still admit quotes and angle brackets — escape before
  // interpolating so the interim shell can never become an XSS sink.
  const escape = (s) => s.replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
  const safePath = escape(pathname);
  const title = safePath === "/login" ? "Orlaya" : "Orlaya Dashboard";
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${title}</title>`,
    "<style>body{font-family:system-ui,sans-serif;background:#FBFBFC;color:#155243;display:flex;align-items:center;justify-content:center;height:100vh;margin:0}main{text-align:center}</style>",
    "</head>",
    "<body>",
    "<main>",
    "<h1>Orlaya</h1>",
    `<p>${safePath === "/login" ? "Gateway panel is starting up." : "Panel UI is served by the Orlaya gateway."}</p>`,
    "</main>",
    "</body>",
    "</html>",
  ].join("");
}
