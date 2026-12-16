// Method/path router matching the route-handler semantics the
// gateway relies on: static segments beat dynamic ones, [...x] catchalls need
// at least one segment, [[...x]] matches zero or more, trailing slashes are
// tolerated, OPTIONS auto-responds with an Allow header when the route has no
// explicit handler, HEAD falls back to GET without a body, and unsupported
// methods get 405 + Allow. The guard runs BEFORE this router, so auth
// rejections win over method/405 handling exactly like the legacy proxy did.
export interface RouteRegistration {
  /** URL pattern with dynamic segments, e.g. /api/v1/videos/[id]. */
  pattern: string;
  /** Route module namespace with exported HTTP method handlers. */
  module: Record<string, unknown>;
  /** Methods exported by the module (informational; used for Allow headers). */
  methods: string[];
}

interface CompiledRoute {
  registration: RouteRegistration;
  regex: RegExp;
  keys: string[];
  ranks: number[];
}

const HTTP_METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"];

function segmentRank(segment) {
  if (/^\[\.\.\..+\]$/.test(segment) || /^\[\[\.\.\..+\]\]$/.test(segment)) return 2;
  if (/^\[[^\]]+\]$/.test(segment)) return 1;
  return 0;
}

function compilePattern(pattern) {
  const keys = [];
  const segs = pattern.replace(/\/+$/, "").split("/").map((seg) => {
    let m;
    if ((m = seg.match(/^\[\[\.\.\.([^\]]+)\]\]$/))) {
      keys.push(m[1]);
      return `(?<${m[1]}>.*)`;
    }
    if ((m = seg.match(/^\[\.\.\.([^\]]+)\]$/))) {
      keys.push(m[1]);
      return `(?<${m[1]}>.+?)`;
    }
    if ((m = seg.match(/^\[([^\]]+)\]$/))) {
      keys.push(m[1]);
      return `(?<${m[1]}>[^/]+)`;
    }
    return seg.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  });
  const regex = new RegExp(`^${segs.join("/")}(?:/)?$`);
  const ranks = pattern.replace(/\/+$/, "").split("/").map(segmentRank);
  return { regex, keys, ranks };
}

function compareRanks(a, b) {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  // Prefix tie: the shorter (more exact) pattern wins.
  return a.length - b.length;
}

export class Router {
  private compiled: CompiledRoute[];

  constructor(registrations: RouteRegistration[]) {
    this.compiled = registrations
      .map((registration) => ({ registration, ...compilePattern(registration.pattern) }))
      .sort((x, y) => compareRanks(x.ranks, y.ranks));
  }

  /** Best-specificity match for a pathname, or null when nothing matches. */
  match(pathname) {
    for (const route of this.compiled) {
      const m = route.regex.exec(pathname);
      if (!m) continue;
      const params = {};
      for (const key of route.keys) {
        const raw = m.groups?.[key];
        if (raw === undefined) continue;
        try {
          params[key] = decodeURIComponent(raw);
        } catch {
          params[key] = raw;
        }
      }
      return { registration: route.registration, params };
    }
    return null;
  }

  /** Whether any registered route handler can serve this pathname (any method). */
  hasRoute(pathname) {
    return this.compiled.some((route) => route.regex.test(pathname));
  }
}

function allowedMethods(registration) {
  const methods = new Set(registration.methods.filter((m) => HTTP_METHODS.includes(m)));
  if (methods.has("GET")) methods.add("HEAD");
  methods.add("OPTIONS");
  return [...methods].sort();
}

/** 204 with an Allow header, the way handler-less routes answer OPTIONS. */
export function autoOptionsResponse(registration) {
  return new Response(null, {
    status: 204,
    headers: { allow: allowedMethods(registration).join(", ") },
  });
}

/** 405 for a method the route does not implement. No Allow header is
 * emitted on these responses. */
export function methodNotAllowedResponse() {
  return new Response(null, { status: 405 });
}

/**
 * Invoke a matched route. `handlers` receives the Web Request and a context
 * carrying `{ params }` as a Promise, matching the route-handler signature.
 */
export async function dispatchRoute(request, registration, params) {
  const handlers = registration.module;
  const handlerArgs = [request, { params: Promise.resolve(params) }];
  const method = request.method.toUpperCase();

  if (method === "OPTIONS" && typeof handlers.OPTIONS === "function") {
    return handlers.OPTIONS(...handlerArgs);
  }
  if (typeof handlers[method] === "function") {
    return handlers[method](...handlerArgs);
  }
  if (method === "HEAD" && typeof handlers.GET === "function") {
    const response = await handlers.GET(...handlerArgs);
    // HEAD: identical headers to GET, no body.
    return new Response(null, {
      status: response.status,
      statusText: response.statusText,
      headers: response.headers,
    });
  }
  if (method === "OPTIONS") {
    return autoOptionsResponse(registration);
  }
  return methodNotAllowedResponse();
}
