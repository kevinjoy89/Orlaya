// Browser-side access to the dashboard's gateway API keys.
//
// The list endpoint only carries a masked form of every key, so a page that
// merely lists keys never holds a usable credential. The raw secret is fetched
// through an explicit reveal request and is kept in this module's memory for
// the lifetime of the panel session, so repeated reveals cost no extra round
// trip.
import { maskApiKey } from "@/shared/utils/maskKey";

export interface ListedApiKey {
  id: string;
  name: string;
  isActive?: boolean;
  createdAt?: string;
  access?: any;
  /** Masked form of the secret, as returned by the list endpoint. */
  keyMasked?: string;
  /** Short, non-reversible handle of the secret. */
  keyFingerprint?: string;
  /** Only present on records whose secret was already revealed. */
  key?: string;
}

// id -> secret, for the keys the user actually asked to see
const revealed = new Map<string, string>();

/** The secret of an already revealed key, or undefined. */
export function cachedApiKeySecret(id: string): string | undefined {
  return revealed.get(id);
}

/** Drop every revealed secret from memory. */
export function clearRevealedApiKeys(): void {
  revealed.clear();
}

/** The masked form of a key record, whatever the record carries. */
export function displayMaskedKey(key: any): string {
  if (!key) return "";
  return key.keyMasked || maskApiKey(key.key);
}

/**
 * The masked list of gateway keys. The response never contains a secret.
 */
export async function fetchApiKeyList(): Promise<ListedApiKey[]> {
  try {
    const res = await fetch("/api/keys", { headers: { Accept: "application/json" } });
    if (!res.ok) return [];
    const data = await res.json().catch(() => ({}));
    return Array.isArray(data?.keys) ? data.keys : [];
  } catch {
    return [];
  }
}

/**
 * The secret of one key, fetched on explicit request.
 */
export async function revealApiKeySecret(id: string): Promise<string> {
  if (!id) return "";
  const cached = revealed.get(id);
  if (cached) return cached;
  const res = await fetch(`/api/keys/${encodeURIComponent(id)}/reveal`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Failed to reveal key ${id}`);
  const data = await res.json().catch(() => ({}));
  const secret = typeof data?.key === "string" ? data.key : "";
  if (secret) revealed.set(id, secret);
  return secret;
}

/**
 * The secrets of several keys, fetched in one round trip.
 */
export async function revealApiKeySecrets(ids: string[]): Promise<Record<string, string>> {
  const wanted = (ids || []).filter((id) => typeof id === "string" && id.length > 0);
  const missing = wanted.filter((id) => !revealed.has(id));
  if (missing.length > 0) {
    try {
      const res = await fetch("/api/keys/reveal", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: missing.slice(0, 50) }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        for (const entry of data?.keys || []) {
          if (entry?.id && typeof entry.key === "string") revealed.set(entry.id, entry.key);
        }
      }
    } catch {
      // fall through: the caller sees the keys it already had
    }
  }
  const out: Record<string, string> = {};
  for (const id of wanted) {
    const secret = revealed.get(id);
    if (secret) out[id] = secret;
  }
  return out;
}

/**
 * The listed keys with the default key's secret attached.
 *
 * A configuration page has to write a credential into an external tool, so it
 * asks for exactly the one key it defaults to. The rest of the list stays
 * masked.
 */
export async function resolveDefaultApiKey(keys: ListedApiKey[]): Promise<ListedApiKey[]> {
  const list = Array.isArray(keys) ? keys : [];
  const first = list[0];
  if (!first?.id) return list;
  try {
    const secret = await revealApiKeySecret(first.id);
    if (!secret) return list;
    return list.map((k) => (k.id === first.id ? { ...k, key: secret } : k));
  } catch {
    return list;
  }
}

/**
 * The fingerprint of a secret, matching the one the list endpoint publishes.
 * Returns null when the platform has no SubtleCrypto (non-secure context).
 */
export async function apiKeyFingerprint(secret: string): Promise<string | null> {
  if (!secret) return null;
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return null;
  try {
    const digest = await subtle.digest("SHA-256", new TextEncoder().encode(secret));
    const hex = Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
    return hex.slice(0, 12);
  } catch {
    return null;
  }
}

/**
 * True when the secret belongs to one of the listed keys.
 */
export async function secretBelongsToListedKey(keys: ListedApiKey[], secret: string): Promise<boolean> {
  if (!secret || !Array.isArray(keys) || keys.length === 0) return false;
  if (keys.some((k) => k.key === secret)) return true;
  const fingerprint = await apiKeyFingerprint(secret);
  if (!fingerprint) return false;
  return keys.some((k) => k.keyFingerprint === fingerprint);
}
