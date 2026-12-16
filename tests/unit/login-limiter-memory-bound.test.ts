// The per-IP tracker is attacker-keyed: under TRUST_PROXY a diverse-IP flood
// mints unlimited buckets and the only built-in eviction was a same-IP
// revisit, so heap usage grew without bound. The tracker now caps entry count
// and evicts the oldest buckets on overflow.
import { describe, it, expect, beforeEach, vi } from "vitest";

let checkLock: (ip: string) => { locked: boolean; retryAfter?: number };
let recordFail: (ip: string) => { remainingBeforeLock: number };
let recordSuccess: (ip: string) => void;

beforeEach(async () => {
  vi.resetModules();
  const limiter = await import("../../src/lib/auth/loginLimiter.js");
  checkLock = limiter.checkLock;
  recordFail = limiter.recordFail;
  recordSuccess = limiter.recordSuccess;
});

describe("login limiter per-IP memory bound", () => {
  it("overflow evicts the oldest buckets so the tracker stays bounded", () => {
    recordFail("198.18.0.1"); // oldest bucket, fails=1
    // Overflow the 10k-entry cap with fresh buckets
    for (let i = 0; i < 12_000; i += 1) {
      recordFail(`198.19.${Math.floor(i / 256)}.${i % 256}`);
    }
    // The first bucket was evicted: its counter restarts (remaining=4) instead
    // of accumulating to 2 (remaining=3)
    expect(recordFail("198.18.0.1").remainingBeforeLock).toBe(4);
    // A recent bucket written after the flood is still tracked with its fails
    expect(recordFail("198.19.46.210").remainingBeforeLock).toBe(3);
  });

  it("locked buckets keep locking while tracked", () => {
    for (let i = 0; i < 5; i += 1) recordFail("198.18.0.2");
    expect(checkLock("198.18.0.2").locked).toBe(true);
    // Flood after the lock: the locked bucket is recent, so it survives eviction
    for (let i = 0; i < 12_000; i += 1) {
      recordFail(`198.20.${Math.floor(i / 256)}.${i % 256}`);
    }
    expect(checkLock("198.18.0.2").locked).toBe(true);
  });
});
