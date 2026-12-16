/**
 * Token refresh requests must be bounded
 *
 * Without a signal the call never settles, and dedupRefresh then keeps reusing
 * the pending promise for every later request on that refresh token, so the
 * provider stays stuck until the process restarts.
 *
 * Transport note: engine/utils/proxyFetch.ts replaces globalThis.fetch with
 * its proxy-aware wrapper at module load, so a plain fetch() here still takes
 * the proxy path. The missing piece is only the abort signal.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { REFRESH_TIMEOUT_MS } from "engine/services/tokenRefresh/constants.js";

vi.mock("jose", () => {
  class TestSignJWT {
    setProtectedHeader() { return this; }
    setIssuer() { return this; }
    setAudience() { return this; }
    setIssuedAt() { return this; }
    setExpirationTime() { return this; }
    async sign() { return "test-jwt"; }
  }

  return {
    SignJWT: TestSignJWT,
    importPKCS8: vi.fn(async () => ({})),
  };
});

const originalFetch = global.fetch;
const quietLog = { debug() {}, info() {}, warn() {}, error() {} };

function hangingFetch() {
  return vi.fn((_url: any, init: any) =>
    new Promise((_resolve, reject) => {
      const abort = () => reject(Object.assign(new Error("aborted"), { name: "TimeoutError" }));
      if (init?.signal?.aborted) return abort();
      init?.signal?.addEventListener("abort", abort, { once: true });
    }),
  );
}

function useFastRefreshTimeout() {
  const nativeTimeout = AbortSignal.timeout;
  return vi.spyOn(AbortSignal, "timeout").mockImplementation((_timeoutMs) =>
    nativeTimeout.call(AbortSignal, 1),
  );
}

const directRefreshers = [
  { name: "Cline", run: (providers: any) => providers.refreshClineToken("cline-timeout", quietLog) },
  { name: "Google OAuth", run: (providers: any) => providers.refreshGoogleToken("google-timeout", "client-id", "client-secret", quietLog) },
  { name: "Codex", run: (providers: any) => providers.refreshCodexToken("codex-timeout", quietLog) },
  { name: "Copilot", run: (providers: any) => providers.refreshCopilotToken("copilot-timeout", quietLog) },
  { name: "CodeBuddy", run: (providers: any) => providers.refreshCodebuddyToken("codebuddy-timeout", quietLog) },
  { name: "CodeBuddy Intl", run: (providers: any) => providers.refreshCodebuddyIntlToken("codebuddy-intl-timeout", quietLog) },
];

describe("token refresh transport timeout", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
    global.fetch = originalFetch;
  });
  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("does not give up on a healthy-but-slow refresh", async () => {
    global.fetch = hangingFetch() as any;
    const { refreshAccessToken } = await import("engine/services/tokenRefresh/providers.js");
    const outcome = await Promise.race([
      refreshAccessToken("claude", "slow-token", {}, console).then(() => "settled"),
      new Promise((resolve) => setTimeout(() => resolve("still-pending"), 200)),
    ]);
    expect(outcome).toBe("still-pending");
  });

  it("hands the refresh request a timeout signal", async () => {
    const fm = hangingFetch();
    global.fetch = fm as any;
    const { refreshAccessToken } = await import("engine/services/tokenRefresh/providers.js");
    void refreshAccessToken("claude", "dead-token", {}, console);
    await new Promise((resolve) => setTimeout(resolve, 0));

    const init = fm.mock.calls[0]?.[1];
    expect(init).toBeDefined();
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal.aborted).toBe(false);
  });

  it.each(directRefreshers)("bounds the $name refresh request", async ({ run }) => {
    const fm = hangingFetch();
    global.fetch = fm as any;
    const timeout = useFastRefreshTimeout();
    const providers = await import("engine/services/tokenRefresh/providers.js");
    const settled = Promise.resolve(run(providers)).then(() => true, () => true);

    const outcome = await Promise.race([
      settled,
      new Promise((resolve) => setTimeout(() => resolve(false), 250)),
    ]);

    expect(outcome).toBe(true);
    expect(timeout).toHaveBeenCalledWith(REFRESH_TIMEOUT_MS);
    const init = fm.mock.calls[0]?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal.aborted).toBe(true);
  });

  it("bounds the Vertex service-account token request", async () => {
    const fm = hangingFetch();
    global.fetch = fm as any;
    const timeout = useFastRefreshTimeout();
    const { refreshVertexToken } = await import("engine/services/tokenRefresh.js");
    const settled = refreshVertexToken({
      client_email: "vertex-timeout@example.com",
      private_key: "test-key",
    }, quietLog).then(() => true, () => true);

    const outcome = await Promise.race([
      settled,
      new Promise((resolve) => setTimeout(() => resolve(false), 250)),
    ]);

    expect(outcome).toBe(true);
    expect(timeout).toHaveBeenCalledWith(REFRESH_TIMEOUT_MS);
    const init = fm.mock.calls[0]?.[1];
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    expect(init.signal.aborted).toBe(true);
  });

  it("stops reusing an in-flight refresh that never settles", async () => {
    vi.useFakeTimers();
    const { dedupRefresh } = await import("engine/services/tokenRefresh/dedup.js");
    const fn = vi.fn(() => new Promise(() => {}));

    void dedupRefresh("claude", "stuck-token", fn, console);
    void dedupRefresh("claude", "stuck-token", fn, console);
    expect(fn).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(61_000);

    // The watchdog dropped the hanging entry, so the next caller retries.
    void dedupRefresh("claude", "stuck-token", fn, console);
    expect(fn).toHaveBeenCalledTimes(2);
  });
});
