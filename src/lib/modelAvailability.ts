// Availability of a built-in model at request time.
//
// The dashboard can delete a built-in model ("Delete this model"), which
// removes it from the model listings. Hiding a model from the listing while it
// keeps serving traffic makes the destructive action a no-op, so the router
// refuses a deleted model as well.
//
// The store is keyed by the provider's *alias* while the router knows the
// provider by its id, so both spellings are checked.
import { getDeletedModels } from "@/lib/db/index.js";
import { getProviderAlias } from "@/shared/constants/providers";

// Short-lived cache: the chat path resolves a model per request, and the
// answer only changes when the operator deletes or restores a model.
const CACHE_TTL_MS = 1000;
let cache: { at: number; deleted: Record<string, string[]> } | null = null;

async function getDeletedMap(): Promise<Record<string, string[]>> {
  const now = Date.now();
  if (cache && now - cache.at < CACHE_TTL_MS) return cache.deleted;
  let deleted: Record<string, string[]> = {};
  try {
    deleted = (await getDeletedModels()) || {};
  } catch {
    deleted = {};
  }
  cache = { at: now, deleted };
  return deleted;
}

/**
 * Whether the model was deleted by the operator and must not be routed.
 *
 * @param {string} provider Provider id or alias the request resolved to
 * @param {string} model Model id
 * @returns {Promise<boolean>} True when the model must not be served
 */
export async function isModelDeleted(provider: string, model: string): Promise<boolean> {
  if (!provider || !model) return false;
  const deleted = await getDeletedMap();
  const alias = getProviderAlias(provider) || provider;
  const candidates = [deleted[alias], deleted[provider]];
  for (const ids of candidates) {
    if (Array.isArray(ids) && ids.includes(model)) return true;
  }
  return false;
}

/** Drop the cached availability snapshot (used by tests and after a write). */
export function resetModelAvailabilityCache() {
  cache = null;
}
