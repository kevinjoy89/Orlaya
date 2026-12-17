// Identity and filter keyed cache for the quick panel data tabs.
//
// Cache reuse is only safe when both the account identity and the visible
// filters match. The identity is a stable, non-reversible tag derived from the
// auth status answer so no account name or email is ever persisted, and every
// key segment is escaped so a filter value cannot forge another identity's key.

/** Identity used while login is disabled and nobody is signed in. */
export const CACHE_IDENTITY_ANONYMOUS = "anon";

/** Identity used while the panel is locked or the auth answer is unusable. */
export const CACHE_IDENTITY_LOCKED = "locked";

export type CacheScope = "overview" | "quota" | "usage" | "routing";

export interface CacheKeyParts {
  scope: CacheScope;
  /** Stable identity tag; see cacheIdentityFromAuthStatus */
  identity: string;
  /** Filters that change the shape of the answer; order does not matter */
  filters?: Record<string, string | number | boolean | null | undefined>;
}

export interface CacheEntry<T> {
  data: T;
  /** Timestamp of the last successful fetch, used for the footer stamp */
  updatedAt: number;
}

export interface PanelCache<T> {
  read(parts: CacheKeyParts): CacheEntry<T> | null;
  write(parts: CacheKeyParts, data: T, updatedAt: number): void;
  dropIdentity(identity: string): void;
  clear(): void;
  size(): number;
}

export interface PanelCacheOptions {
  /** Maximum number of cached filter combinations; the oldest is evicted */
  limit?: number;
}

const DEFAULT_LIMIT = 24;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function escapeSegment(value: string): string {
  return value.replace(/%/g, "%25").replace(/\|/g, "%7C").replace(/=/g, "%3D");
}

/**
 * Derive the cache identity from a /api/auth/status answer.
 *
 * Only the coarse account attributes are hashed so two signed-in accounts can
 * never share a cache entry while the raw name and email stay out of the key.
 *
 * @param payload Parsed auth status answer
 * @return A stable identity tag
 */
export function cacheIdentityFromAuthStatus(payload: unknown): string {
  const data = isRecord(payload) ? payload : {};
  const authenticated = data.authenticated === true;
  const requireLogin = data.requireLogin !== false;
  if (!authenticated) return requireLogin ? CACHE_IDENTITY_LOCKED : CACHE_IDENTITY_ANONYMOUS;
  const material = [data.loginMethod, data.displayName, data.oidcName, data.oidcEmail, data.samlName, data.samlEmail]
    .map((value) => (typeof value === "string" ? value.trim() : ""))
    .join("\u0000");
  return `user:${fnv1a(material)}`;
}

function fnv1a(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

/**
 * Build the cache key for one scope, identity and filter combination.
 *
 * Filter names are sorted so two call sites that pass the same filters in a
 * different order still share one entry.
 *
 * @param parts Scope, identity and the active filters
 * @return An escaped, order-independent cache key
 */
export function cacheKey(parts: CacheKeyParts): string {
  const filters = parts.filters ?? {};
  const encoded = Object.keys(filters)
    .sort()
    .map((name) => {
      const value = filters[name];
      if (value === undefined || value === null) return null;
      return `${escapeSegment(name)}=${escapeSegment(String(value))}`;
    })
    .filter((pair): pair is string => pair !== null)
    .join("&");
  return `${escapeSegment(parts.scope)}|${escapeSegment(parts.identity)}|${encoded}`;
}

/**
 * Create an in-memory cache with a bounded number of entries.
 *
 * @param options Cache size limit
 * @return The cache used by the refresh controller
 */
export function createPanelCache<T>(options: PanelCacheOptions = {}): PanelCache<T> {
  const limit = Math.max(1, options.limit ?? DEFAULT_LIMIT);
  // Insertion order doubles as the eviction order: the oldest key is first
  const entries = new Map<string, CacheEntry<T>>();

  const writeEntry = (key: string, entry: CacheEntry<T>) => {
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > limit) {
      const oldest = entries.keys().next();
      if (oldest.done) break;
      entries.delete(oldest.value);
    }
  };

  return {
    read: (parts) => entries.get(cacheKey(parts)) ?? null,
    write: (parts, data, updatedAt) => writeEntry(cacheKey(parts), { data, updatedAt }),
    dropIdentity: (identity) => {
      const target = escapeSegment(identity);
      for (const key of [...entries.keys()]) {
        // Key layout is scope|identity|filters; identity never contains a raw pipe
        if (key.split("|")[1] === target) entries.delete(key);
      }
    },
    clear: () => entries.clear(),
    size: () => entries.size,
  };
}
