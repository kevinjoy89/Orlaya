// The login limiter keys its buckets on the client IP, and the IP the acceptor
// stamps comes from X-Forwarded-For whenever the request arrives through a
// loopback hop — a value the client chooses. Rotating that header therefore
// rotated the bucket, and the per-IP lockout bought the attacker nothing.
//
// A second, shared bucket caps the total number of failed logins per window,
// so the rotation buys nothing at all.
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

describe("login limiter buckets", () => {
  it("locks a single source after the per-IP threshold", () => {
    for (let i = 0; i < 5; i++) recordFail("10.0.0.1");

    const lock = checkLock("10.0.0.1");
    expect(lock.locked).toBe(true);
    expect(lock.retryAfter).toBeGreaterThan(0);
  });

  it("does not lock a source that has not failed", () => {
    recordFail("10.0.0.1");

    expect(checkLock("10.0.0.2").locked).toBe(false);
  });

  it("clears the per-IP bucket on a successful login", () => {
    for (let i = 0; i < 4; i++) recordFail("10.0.0.1");
    recordSuccess("10.0.0.1");

    expect(checkLock("10.0.0.1").locked).toBe(false);
  });

  it("locks every source once the shared budget is exhausted by rotating IPs", () => {
    // Five failures per source is the per-IP threshold, so each of the four
    // sources below would still be trying when the shared budget runs out.
    for (const ip of ["1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4"]) {
      for (let i = 0; i < 5; i++) recordFail(ip);
    }

    const fresh = checkLock("5.5.5.5");
    expect(fresh.locked).toBe(true);
    expect(fresh.retryAfter).toBeGreaterThan(0);
  });

  it("keeps the shared budget after a successful login", () => {
    for (const ip of ["1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4"]) {
      for (let i = 0; i < 5; i++) recordFail(ip);
    }
    expect(checkLock("9.9.9.9").locked).toBe(true);

    // A successful login clears that source's own bucket, but the shared
    // budget survives it — otherwise guessing the password would also reset
    // the counter that limits the guessing.
    recordSuccess("1.1.1.1");

    expect(checkLock("1.1.1.1").locked).toBe(true);
    expect(checkLock("9.9.9.9").locked).toBe(true);
  });
});
