// Response helpers for route handlers.
//
// These helpers keep the exact wire contract the gateway produced before:
// JSON bodies carry `application/json;charset=utf-8`, an `undefined` body
// serializes to `null`, and redirects are bare 3xx responses with a Location
// header (307 by default).
import type { CookieJar } from "./context.js";

/** Content-Type used for every JSON response. */
const JSON_CONTENT_TYPE = "application/json;charset=utf-8";

/**
 * Headers for responses that carry credentials or session material.
 *
 * Without an explicit cache directive a response holding a token may be stored
 * by the browser's HTTP cache and replayed from disk, outliving the session
 * that produced it. Credential-bearing responses opt into `no-store`.
 */
export const NO_STORE_HEADERS = { "Cache-Control": "no-store" } as const;

/**
 * Build a JSON response.
 *
 * @param body Serialized as JSON; `undefined` becomes `null` like the old helper
 * @param init Optional status, status text and headers; explicit headers win
 * @returns A Response with the JSON content type unless the caller set one
 */
export function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers ?? {});
  if (!headers.has("content-type")) headers.set("content-type", JSON_CONTENT_TYPE);
  return new Response(JSON.stringify(body ?? null), {
    status: init.status ?? 200,
    statusText: init.statusText,
    headers,
  });
}

/**
 * Build a redirect response.
 *
 * @param url Absolute or relative Location target
 * @param init Status number or ResponseInit; defaults to 307
 * @returns A bodyless response carrying the Location header
 */
export function redirectResponse(url: string | URL, init: number | ResponseInit = 307): Response {
  const status = typeof init === "number" ? init : (init?.status ?? 307);
  const headers = new Headers(typeof init === "object" && init?.headers ? init.headers : {});
  headers.set("location", String(url));
  return new Response(null, { status, headers });
}

/**
 * Append the Set-Cookie values recorded in a CookieJar to a response.
 *
 * Attribute serialization is the jar's (shared with request-scoped cookie
 * writes), and each value is appended separately so multiple cookies survive.
 *
 * @param response Response to clone with the extra cookies
 * @param jar Jar holding serialized Set-Cookie values
 * @returns The original response when the jar has no values, else a clone
 */
export function appendCookies(response: Response, jar: CookieJar): Response {
  if (jar.setCookieValues.length === 0) return response;
  const headers = new Headers(response.headers);
  for (const value of jar.setCookieValues) headers.append("set-cookie", value);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
