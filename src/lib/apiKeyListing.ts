// Serialization of gateway API keys for the dashboard.
//
// A gateway key is a live bearer credential for /v1: it authorises inference
// against the user's own providers. Shipping it in a list response means any
// script running in the dashboard origin can read it, so listings carry a
// masked form and the raw value is only handed out by an explicit reveal.
import crypto from "node:crypto";
import { maskApiKey } from "@/shared/utils/maskKey";

/**
 * A listed key without its secret.
 *
 * @param key The stored key record
 * @returns The record without `key`, plus a masked form and a fingerprint
 */
export function toListedKey(key: any) {
  if (!key) return null;
  const { key: secret, ...rest } = key;
  return {
    ...rest,
    keyMasked: maskApiKey(secret),
    // Short, stable, non-reversible handle for the key.
    keyFingerprint: secret ? crypto.createHash("sha256").update(String(secret)).digest("hex").slice(0, 12) : "",
  };
}

/**
 * A key with its secret, for the endpoints the user explicitly asked for.
 *
 * @param key The stored key record
 */
export function toRevealedKey(key: any) {
  if (!key) return null;
  return { ...key };
}
