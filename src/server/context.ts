// Per-request state shared between the HTTP bridge and request-scoped code
// (guard, handlers, route modules). Every consumer reads from this
// AsyncLocalStorage zone, so state never leaks across requests.
import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Cookie mutation jar backing requestCookies() and the Set-Cookie values a
 * route appends to its response. Mutations are collected as fully serialized
 * Set-Cookie header values and applied to the outgoing response by the bridge.
 */
export class CookieJar {
  /** Fully serialized Set-Cookie values, in mutation order. */
  readonly setCookieValues: string[] = [];

  /** Read view over the incoming Cookie header. */
  private readonly incoming: Map<string, string>;

  constructor(cookieHeader = "") {
    this.incoming = new Map();
    for (const part of String(cookieHeader).split(";")) {
      const i = part.indexOf("=");
      if (i < 0) continue;
      const name = part.slice(0, i).trim();
      if (!name) continue;
      // Keep the raw (still URL-encoded) value; cookie values are stored verbatim.
      const value = part.slice(i + 1).trim();
      if (!this.incoming.has(name)) this.incoming.set(name, value);
    }
  }

  get(name) {
    if (!this.incoming.has(name)) return undefined;
    return { name, value: this.incoming.get(name) };
  }

  getAll() {
    return [...this.incoming.entries()].map(([name, value]) => ({ name, value }));
  }

  has(name) {
    return this.incoming.has(name);
  }

  /**
   * Record a Set-Cookie for the outgoing response. Attribute serialization
   * mirrors the cookie jar output (Path before the others, Expires +
   * Max-Age for a bounded lifetime).
   */
  set(name, value, opts: any = {}) {
    this.incoming.set(name, value === undefined || value === null ? "" : String(value));
    const parts = [`${name}=${value === undefined || value === null ? "" : String(value)}`];
    parts.push(`Path=${opts.path ?? "/"}`);
    const maxAge = opts.maxAge;
    if (typeof maxAge === "number" && Number.isFinite(maxAge)) {
      const expires = new Date(Date.now() + maxAge * 1000).toUTCString();
      parts.push(`Expires=${expires}`);
      parts.push(`Max-Age=${Math.floor(maxAge)}`);
    } else if (opts.expires instanceof Date) {
      parts.push(`Expires=${opts.expires.toUTCString()}`);
    }
    if (opts.httpOnly) parts.push("HttpOnly");
    if (opts.secure) parts.push("Secure");
    if (opts.sameSite) {
      const s = String(opts.sameSite);
      parts.push(`SameSite=${s.charAt(0).toUpperCase()}${s.slice(1).toLowerCase()}`);
    }
    this.setCookieValues.push(parts.join("; "));
    return this;
  }

  /** Deleting an incoming cookie records an immediate-expiry Set-Cookie. */
  delete(name) {
    this.incoming.delete(name);
    this.setCookieValues.push(`${name}=; Path=/; Expires=Thu, 01 Jan 1970 00:00:00 GMT; Max-Age=0`);
    return this;
  }
}

export interface RequestState {
  /** Post-stamping request headers (x-9r-real-ip etc. already applied). */
  headers: Headers;
  /** Mutation jar for request-scoped cookie writes. */
  cookies: CookieJar;
  /** Unspoofable TCP peer address (already stamped into x-9r-real-ip). */
  peerAddress: string;
  /** True when forwarding headers were seen on a loopback proxy hop. */
  viaProxy: boolean;
  /** Finish hook used to reject startup-invariant violations per request. */
  requestId: number;
}

const storage = new AsyncLocalStorage<RequestState>();

/** Run `fn` with `state` installed as the current request zone. */
export function runWithRequestState<T>(state: RequestState, fn: () => Promise<T>): Promise<T> {
  return storage.run(state, fn);
}

export function currentRequestState(): RequestState | undefined {
  return storage.getStore();
}

/** Like currentRequestState but throws when called outside the dispatch zone. */
export function requireRequestState(): RequestState {
  const state = storage.getStore();
  if (!state) {
    throw new Error("No request context — framework-agnostic request APIs must run inside dispatch()");
  }
  return state;
}

/**
 * Headers of the current request, with peer stamping already applied.
 *
 * @returns The request Headers of the active dispatch zone
 */
export function requestHeaders(): Headers {
  return requireRequestState().headers;
}

/**
 * Cookie jar of the current request. Writes record Set-Cookie values that the
 * HTTP bridge appends to the outgoing response.
 *
 * @returns The cookie jar of the active dispatch zone
 */
export function requestCookies(): CookieJar {
  return requireRequestState().cookies;
}
