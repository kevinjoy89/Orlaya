import { describe, it, expect, vi, beforeEach } from "vitest";

// The lock is checked when a request arrives, but a failure is only recorded
// after the password has been compared. bcryptjs never yields to the event loop
// while comparing, so back-to-back requests are serialized and the gap only
// opens when a request waits for its body: every request of such a burst passes
// the check, and the whole burst is compared before the first failure lands

const stats = vi.hoisted(() => ({ compares: 0 }));
const mocks = vi.hoisted(() => ({
  getSettings: vi.fn(),
  validateSamlResponse: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({ getSettings: mocks.getSettings }));
vi.mock("bcryptjs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("bcryptjs")>();
  const compare = actual.default.compare;
  return {
    default: {
      ...actual.default,
      compare: (...args: any[]) => {
        stats.compares += 1;
        return compare(...args);
      },
    },
  };
});
vi.mock("@/server/context", () => ({
  requestCookies: vi.fn(async () => ({
    get: () => undefined,
    set: () => {},
    delete: () => {},
  })),
}));
// The real module writes a signing key into DATA_DIR when it is evaluated
vi.mock("@/lib/auth/dashboardSession", () => ({
  setDashboardAuthCookie: vi.fn(),
}));
vi.mock("@/lib/auth/saml.js", () => ({
  getSamlBaseUrl: () => "https://router.test",
  isSamlConfigured: () => true,
  pickSamlDisplayName: () => "SAML user",
  pickSamlEmail: () => null,
  validateSamlResponse: mocks.validateSamlResponse,
}));

const CORRECT_PASSWORD = "correct-password";
const MAX_FAILS_BEFORE_LOCK = 5;
const BURST_SIZE = 20;
// Far beyond what any source has left, so a session here means the budget was bypassed
const CORRECT_POSITION = 15;

let LOGIN: (request: Request) => Promise<Response>;
let ACS: (request: Request) => Promise<Response>;
let limiter: typeof import("../../src/lib/auth/loginLimiter.js");
let storedHash: string;

beforeEach(async () => {
  vi.resetModules();
  ({ POST: LOGIN } = await import("../../src/server/routes/api/auth/login/route.js"));
  ({ POST: ACS } = await import("../../src/server/routes/api/auth/saml/acs/route.js"));
  limiter = await import("../../src/lib/auth/loginLimiter.js");

  const bcrypt = (await import("bcryptjs")).default;
  storedHash = bcrypt.hashSync(CORRECT_PASSWORD, 4);
  stats.compares = 0;
  mocks.getSettings.mockReset();
  mocks.getSettings.mockResolvedValue({ password: storedHash, requireLogin: true, authMode: "password" });
  mocks.validateSamlResponse.mockReset();
  mocks.validateSamlResponse.mockImplementation(async () => {
    throw new Error("invalid assertion");
  });
});

function loginRequest(body: string | Record<string, unknown>) {
  return new Request("http://127.0.0.1:20128/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function acsRequest() {
  const formData = new FormData();
  formData.set("SAMLResponse", "bm90LXZhbGlk");
  return new Request("https://router.test/api/auth/saml/acs", { method: "POST", body: formData });
}

const statusCount = (responses: Response[], status: number) =>
  responses.filter((response) => response.status === status).length;

describe("login admission budget", () => {
  it("compares only the attempt a source has left when a burst follows four failures", async () => {
    for (let i = 0; i < MAX_FAILS_BEFORE_LOCK - 1; i += 1) {
      expect((await LOGIN(loginRequest({ password: `warmup-${i}` }))).status).toBe(401);
    }
    stats.compares = 0;

    const responses = await Promise.all(
      Array.from({ length: BURST_SIZE }, (_, i) =>
        LOGIN(loginRequest({ password: i === CORRECT_POSITION ? CORRECT_PASSWORD : `wrong-${i}` }))
      )
    );

    expect(stats.compares).toBe(1);
    expect(statusCount(responses, 200)).toBe(0);
    // The one admitted guess is wrong too, so it locks the source on completion
    expect(statusCount(responses, 429)).toBe(BURST_SIZE);
  });

  it("compares at most the per-source budget when a burst arrives from a clean state", async () => {
    const responses = await Promise.all(
      Array.from({ length: BURST_SIZE }, (_, i) => LOGIN(loginRequest({ password: `wrong-${i}` })))
    );

    expect(stats.compares).toBe(MAX_FAILS_BEFORE_LOCK);
    expect(statusCount(responses, 401)).toBe(MAX_FAILS_BEFORE_LOCK - 1);
    expect(statusCount(responses, 429)).toBe(BURST_SIZE - (MAX_FAILS_BEFORE_LOCK - 1));
  });

  it("still admits the attempt a source has left", async () => {
    for (let i = 0; i < MAX_FAILS_BEFORE_LOCK - 1; i += 1) {
      await LOGIN(loginRequest({ password: `warmup-${i}` }));
    }

    const response = await LOGIN(loginRequest({ password: CORRECT_PASSWORD }));

    expect(response.status).toBe(200);
  });

  it("does not spend the budget on requests that fail before the comparison", async () => {
    for (let i = 0; i < MAX_FAILS_BEFORE_LOCK; i += 1) {
      expect((await LOGIN(loginRequest("{not json"))).status).toBe(500);
    }

    const response = await LOGIN(loginRequest({ password: CORRECT_PASSWORD }));

    expect(response.status).toBe(200);
  });
});

describe("SAML callback admission budget", () => {
  it("validates only the attempt a source has left when a burst follows four failures", async () => {
    for (let i = 0; i < MAX_FAILS_BEFORE_LOCK - 1; i += 1) {
      expect((await ACS(acsRequest())).status).toBeGreaterThanOrEqual(300);
    }
    mocks.validateSamlResponse.mockClear();

    const responses = await Promise.all(
      Array.from({ length: BURST_SIZE }, () => ACS(acsRequest()))
    );

    expect(mocks.validateSamlResponse).toHaveBeenCalledTimes(1);
    expect(responses.filter((response) => response.status >= 300)).toHaveLength(BURST_SIZE);
  });
});

describe("login limiter admission", () => {
  it("admits no more attempts than the per-source budget while they are pending", () => {
    const pending = Array.from({ length: MAX_FAILS_BEFORE_LOCK }, () => limiter.beginAttempt("10.0.0.1"));
    expect(pending.filter((attempt) => attempt.locked)).toHaveLength(0);

    const refused = limiter.beginAttempt("10.0.0.1");
    expect(refused.locked).toBe(true);
    expect(refused.retryAfter).toBeGreaterThan(0);

    for (const attempt of pending) attempt.fail();

    expect(limiter.checkLock("10.0.0.1").locked).toBe(true);
    expect(limiter.checkLock("10.0.0.2").locked).toBe(false);
  });

  it("returns the slot when an attempt is released without a result", () => {
    for (let i = 0; i < MAX_FAILS_BEFORE_LOCK; i += 1) limiter.beginAttempt("10.0.0.1").release();

    expect(limiter.beginAttempt("10.0.0.1").locked).toBe(false);
    expect(limiter.recordFail("10.0.0.1").remainingBeforeLock).toBe(MAX_FAILS_BEFORE_LOCK - 1);
  });

  it("settles an attempt at most once", () => {
    const attempt = limiter.beginAttempt("10.0.0.1");

    expect(attempt.fail()).toEqual({ remainingBeforeLock: MAX_FAILS_BEFORE_LOCK - 1 });
    attempt.fail();
    attempt.release();

    expect(limiter.recordFail("10.0.0.1").remainingBeforeLock).toBe(MAX_FAILS_BEFORE_LOCK - 2);
  });

  it("clears the source bucket on success without recording a failure", () => {
    for (let i = 0; i < MAX_FAILS_BEFORE_LOCK - 1; i += 1) limiter.recordFail("10.0.0.1");

    limiter.beginAttempt("10.0.0.1").succeed();

    expect(limiter.checkLock("10.0.0.1").locked).toBe(false);
    expect(limiter.recordFail("10.0.0.1").remainingBeforeLock).toBe(MAX_FAILS_BEFORE_LOCK - 1);
  });

  it("counts the pending attempts of every source against the shared budget", () => {
    for (const ip of ["1.1.1.1", "2.2.2.2", "3.3.3.3", "4.4.4.4"]) {
      for (let i = 0; i < MAX_FAILS_BEFORE_LOCK; i += 1) limiter.beginAttempt(ip);
    }

    const fresh = limiter.beginAttempt("5.5.5.5");
    expect(fresh.locked).toBe(true);
    expect(fresh.retryAfter).toBeGreaterThan(0);
  });
});
