const REFRESH_RESULT_TTL_MS = 10_000;
// An in-flight refresh that never settles must not be reused forever: the entry
// is dropped after this window so the next caller starts a fresh attempt.
const REFRESH_INFLIGHT_WATCHDOG_MS = 60_000;
const refreshDedupCache = new Map();

export async function dedupRefresh(provider, oldToken, fn, log) {
  if (!oldToken) return fn();
  const key = `${provider}:${oldToken}`;
  const hit = refreshDedupCache.get(key);
  if (hit) {
    if (hit.promise) {
      log?.info?.("TOKEN_REFRESH", `Reusing in-flight refresh for ${provider}`);
      return hit.promise;
    }
    if (hit.expiresAt > Date.now()) {
      log?.info?.("TOKEN_REFRESH", `Reusing recent refresh result for ${provider}`);
      return hit.result;
    }
    refreshDedupCache.delete(key);
  }
  const promise = (async () => {
    try {
      const result = await fn();
      refreshDedupCache.set(key, { result, expiresAt: Date.now() + REFRESH_RESULT_TTL_MS });
      return result;
    } catch (err) {
      refreshDedupCache.delete(key);
      throw err;
    }
  })();
  refreshDedupCache.set(key, { promise });
  // Drop a hanging entry instead of keeping it. Without this a single stalled
  // refresh endpoint pins the provider until the process restarts, because
  // every later caller on the same token reuses the pending promise.
  const entry = refreshDedupCache.get(key);
  const watchdog = setTimeout(() => {
    if (refreshDedupCache.get(key) === entry && entry?.promise === promise) {
      refreshDedupCache.delete(key);
    }
  }, REFRESH_INFLIGHT_WATCHDOG_MS);
  watchdog.unref?.();
  promise.finally(() => clearTimeout(watchdog)).catch(() => {});
  return promise;
}
