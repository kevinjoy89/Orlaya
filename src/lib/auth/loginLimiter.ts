// In-memory progressive lockout for dashboard login. Resets on process restart.
import { hasTrustedPeerHeaders } from "./trustedPeer.js";

const MAX_FAILS_BEFORE_LOCK = 5;
const LOCK_STEPS_MS = [30_000, 120_000, 600_000, 1_800_000]; // 30s, 2m, 10m, 30m
const FAIL_WINDOW_MS = 60 * 60 * 1000; // 1h since last fail → auto reset

// A per-IP bucket alone cannot stop password guessing: the limiter keys on the
// client IP, and the IP the acceptor stamps comes from X-Forwarded-For whenever
// the request arrives through a loopback hop — a value the client picks. A
// rotating header therefore rotates the bucket. The global bucket below caps
// the total number of guesses per window no matter which source IP they come
// from, so the rotation buys the attacker nothing.
const GLOBAL_MAX_FAILS_BEFORE_LOCK = 20;
const GLOBAL_LOCK_STEPS_MS = [300_000, 900_000, 1_800_000]; // 5m, 15m, 30m

const attempts = new Map(); // ip → { fails, lockUntil, lockLevel, lastFailAt }
const globalAttempt = { fails: 0, lockUntil: 0, lockLevel: 0, lastFailAt: 0 };

// Attempts that passed admission and are not settled yet. A failure is only
// recorded once the password has been compared, so the budgets above have to
// count these as well or every request of a concurrent burst passes the lock
// check before the first failure lands
const pending = new Map(); // ip → count
let globalPending = 0;

// Reported when the budget is spent on attempts still being compared; none of
// them is a lock yet, and they settle within moments
const PENDING_RETRY_AFTER_SEC = 1;

// The per-IP map is attacker-keyed: under TRUST_PROXY a diverse-IP flood mints
// unlimited buckets and the only built-in eviction is a same-IP revisit, so
// memory grows without bound. Entry count is capped and stale buckets are
// swept on the write path; per-IP eviction is a memory bound only — the global
// bucket below still caps total guesses no matter which buckets were evicted
const MAX_TRACKED_IPS = 10_000;
const SWEEP_INTERVAL_MS = 5 * 60 * 1000;
let lastSweepAt = 0;

function expiredEntry(e, t) {
  return Boolean(
    e.lastFailAt &&
      t - e.lastFailAt > FAIL_WINDOW_MS &&
      (!e.lockUntil || t >= e.lockUntil),
  );
}

function sweepAttempts() {
  const t = now();
  if (t - lastSweepAt < SWEEP_INTERVAL_MS) return;
  lastSweepAt = t;
  for (const [ip, e] of attempts) {
    if (expiredEntry(e, t)) attempts.delete(ip);
  }
}

function evictOverflow() {
  // Map iteration is insertion-ordered: the oldest buckets go first, so
  // recent (likely locked) attackers evict last
  while (attempts.size >= MAX_TRACKED_IPS) {
    const oldest = attempts.keys().next().value;
    if (oldest === undefined) break;
    attempts.delete(oldest);
  }
}

function now() { return Date.now(); }

function getEntry(ip) {
  const e = attempts.get(ip);
  if (!e) return null;
  // Auto reset if window expired and not currently locked
  if (e.lastFailAt && now() - e.lastFailAt > FAIL_WINDOW_MS && (!e.lockUntil || now() >= e.lockUntil)) {
    attempts.delete(ip);
    return null;
  }
  return e;
}

function getGlobalEntry() {
  if (
    globalAttempt.lastFailAt &&
    now() - globalAttempt.lastFailAt > FAIL_WINDOW_MS &&
    (!globalAttempt.lockUntil || now() >= globalAttempt.lockUntil)
  ) {
    globalAttempt.fails = 0;
    globalAttempt.lockUntil = 0;
    globalAttempt.lockLevel = 0;
    globalAttempt.lastFailAt = 0;
  }
  return globalAttempt;
}

function globalLockState() {
  const g = getGlobalEntry();
  if (!g.lockUntil || g.lockUntil <= now()) return { locked: false, retryAfter: 0 };
  return { locked: true, retryAfter: Math.ceil((g.lockUntil - now()) / 1000) };
}

export function checkLock(ip) {
  const global = globalLockState();
  const e = getEntry(ip);
  if (!e || !e.lockUntil) return global;
  const remaining = e.lockUntil - now();
  if (remaining <= 0) return global;
  return { locked: true, retryAfter: Math.max(Math.ceil(remaining / 1000), global.retryAfter) };
}

export function recordFail(ip) {
  sweepAttempts();
  const e = getEntry(ip) || { fails: 0, lockUntil: 0, lockLevel: 0, lastFailAt: 0 };
  e.fails += 1;
  e.lastFailAt = now();
  if (e.fails >= MAX_FAILS_BEFORE_LOCK) {
    const step = LOCK_STEPS_MS[Math.min(e.lockLevel, LOCK_STEPS_MS.length - 1)];
    e.lockUntil = now() + step;
    e.lockLevel += 1;
    e.fails = 0;
  }
  if (!attempts.has(ip)) evictOverflow();
  attempts.set(ip, e);

  const g = getGlobalEntry();
  g.fails += 1;
  g.lastFailAt = now();
  if (g.fails >= GLOBAL_MAX_FAILS_BEFORE_LOCK) {
    const step = GLOBAL_LOCK_STEPS_MS[Math.min(g.lockLevel, GLOBAL_LOCK_STEPS_MS.length - 1)];
    g.lockUntil = now() + step;
    g.lockLevel += 1;
    g.fails = 0;
  }

  return { remainingBeforeLock: Math.max(0, MAX_FAILS_BEFORE_LOCK - e.fails) };
}

export function recordSuccess(ip) {
  attempts.delete(ip);
  // The global bucket deliberately survives a successful login: resetting it
  // would hand an attacker who guessed the password a way to clear the budget.
}

// Admission and reservation in one synchronous step. The returned ticket is
// settled at most once: fail() and succeed() record the outcome, release()
// only returns the slot
export function beginAttempt(ip) {
  const lock = checkLock(ip);
  if (lock.locked) return { locked: true, retryAfter: lock.retryAfter };
  const entry = getEntry(ip);
  const global = getGlobalEntry();
  const fails = entry ? entry.fails : 0;
  const budgetSpent =
    (fails + (pending.get(ip) || 0) >= MAX_FAILS_BEFORE_LOCK) ||
    (global.fails + globalPending >= GLOBAL_MAX_FAILS_BEFORE_LOCK);
  if (budgetSpent) return { locked: true, retryAfter: PENDING_RETRY_AFTER_SEC };

  pending.set(ip, (pending.get(ip) || 0) + 1);
  globalPending += 1;
  let settled = false;
  const settle = (ok) => {
    if (settled) return undefined;
    settled = true;
    const stillPending = (pending.get(ip) || 1) - 1;
    if (stillPending > 0) pending.set(ip, stillPending);
    else pending.delete(ip);
    globalPending -= 1;
    if (ok === true) recordSuccess(ip);
    if (ok === false) return recordFail(ip);
    return undefined;
  };
  return {
    locked: false,
    retryAfter: 0,
    fail: () => settle(false),
    succeed: () => settle(true),
    release: () => settle(undefined),
  };
}

export function getClientIp(request) {
  // Trusted only when custom-server.js proves it stamped the header from the TCP socket;
  // otherwise a client could rotate the value to escape its own lockout bucket.
  if (hasTrustedPeerHeaders(request)) {
    const realIp = request.headers.get("x-9r-real-ip");
    if (realIp) return realIp;
  }
  // Behind a trusted reverse proxy that overwrites XFF with the real client IP.
  if (process.env.TRUST_PROXY === "true") {
    const xff = request.headers.get("x-forwarded-for");
    if (xff) return xff.split(",")[0].trim();
  }
  // Direct exposure without custom-server: single bucket so spoofed XFF
  // rotation cannot escape the limiter.
  return "unknown";
}
