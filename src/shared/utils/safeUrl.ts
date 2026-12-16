// URL scheme allowlist for URLs that come from outside the dashboard.
//
// Provider responses and upstream feeds are untrusted input: an OpenAI-compatible
// node pointed at a hostile endpoint can return `{"url":"javascript:…"}`. An
// <a href="javascript:…"> or <img src="javascript:…"> executes in the
// dashboard's own origin, so such a value turns a provider response into
// script execution with access to the session cookie and the stored keys.
//
// Only the schemes that can carry an image are allowed for media, and
// `data:` is limited to raster images (an inline SVG can carry script).

const SAFE_MEDIA_SCHEMES = new Set(["http:", "https:", "blob:"]);
const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpe?g|gif|webp|bmp);/i;

/**
 * A URL that is safe to use as an image source or download target.
 *
 * @param raw The candidate URL, usually from a provider response
 * @returns The URL, or an empty string when the scheme is not allowed
 */
export function safeMediaUrl(raw: unknown): string {
  const url = typeof raw === "string" ? raw.trim() : "";
  if (!url) return "";
  if (/^data:/i.test(url)) return SAFE_DATA_IMAGE.test(url) ? url : "";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  return SAFE_MEDIA_SCHEMES.has(parsed.protocol) ? url : "";
}

/**
 * A URL that is safe to open as a link (http/https only).
 *
 * @param raw The candidate URL, usually from an upstream feed
 * @returns The URL, or an empty string when the scheme is not allowed
 */
export function safeExternalLink(raw: unknown): string {
  const url = typeof raw === "string" ? raw.trim() : "";
  if (!url) return "";
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return "";
  }
  return parsed.protocol === "http:" || parsed.protocol === "https:" ? url : "";
}
