// Bounded in-memory routing trace store.
//
// One trace groups every attempt that one gateway inference request actually
// made (account switch, model fallback, request-level retry). Traces are never
// persisted: a restart starts empty and old traces fall out of the fixed ring.
import { describe, it, expect, beforeEach, vi } from "vitest";
import {
  ROUTING_TRACE_CAPACITY,
  classifyAttemptOutcome,
  finishRoutingTrace,
  getRoutingTrace,
  getRoutingTraces,
  recordRoutingAttempt,
  startRoutingTrace,
  __test__,
} from "@/server/quickPanel/routingTrace";

const T0 = new Date("2026-12-17T04:00:00.000Z").getTime();

beforeEach(() => {
  __test__.reset();
});

function attempt(overrides: Record<string, unknown> = {}) {
  return {
    model: "gpt-5.5",
    provider: "openai",
    account: "work@example.org",
    outcome: "success" as const,
    durationMs: 320,
    promptTokens: 100,
    completionTokens: 20,
    ...overrides,
  };
}

describe("routing trace store", () => {
  it("keeps attempts in the real order they happened", () => {
    startRoutingTrace("req-1", T0);
    recordRoutingAttempt("req-1", attempt({ outcome: "rate_limited", durationMs: 320 }));
    recordRoutingAttempt("req-1", attempt({ outcome: "unavailable", durationMs: 810, account: "backup@example.org" }));
    recordRoutingAttempt("req-1", attempt({ outcome: "success", durationMs: 2340, model: "claude-opus", provider: "anthropic" }));
    finishRoutingTrace("req-1", "success", T0 + 3500);

    const trace = getRoutingTrace("req-1");
    expect(trace).not.toBeNull();
    expect(trace!.attempts.map((a) => a.index)).toEqual([1, 2, 3]);
    expect(trace!.attempts.map((a) => a.outcome)).toEqual(["rate_limited", "unavailable", "success"]);
    expect(trace!.attempts.map((a) => a.model)).toEqual(["gpt-5.5", "gpt-5.5", "claude-opus"]);
    expect(trace!.attempts.map((a) => a.provider)).toEqual(["openai", "openai", "anthropic"]);
    expect(trace!.attempts.map((a) => a.durationMs)).toEqual([320, 810, 2340]);
  });

  it("summarizes the final status, fallback count, total duration and available tokens", () => {
    startRoutingTrace("req-2", T0);
    recordRoutingAttempt("req-2", attempt({ outcome: "rate_limited", promptTokens: 0, completionTokens: 0 }));
    recordRoutingAttempt("req-2", attempt({ outcome: "success", durationMs: 2340, promptTokens: 8000, completionTokens: 200 }));
    finishRoutingTrace("req-2", "success", T0 + 3470);

    const trace = getRoutingTrace("req-2")!;
    expect(trace.finalStatus).toBe("success");
    expect(trace.fallbackCount).toBe(1);
    expect(trace.totalDurationMs).toBe(3470);
    expect(trace.availableTokens).toBe(8200);
    expect(trace.finishedAt).toBe(new Date(T0 + 3470).toISOString());
  });

  it("keeps zero-token failed attempts instead of filtering them out", () => {
    startRoutingTrace("req-3", T0);
    recordRoutingAttempt("req-3", attempt({ outcome: "rate_limited", promptTokens: 0, completionTokens: 0, durationMs: 120 }));
    recordRoutingAttempt("req-3", attempt({ outcome: "success", promptTokens: 10, completionTokens: 5 }));
    finishRoutingTrace("req-3", "success", T0 + 500);

    const trace = getRoutingTrace("req-3")!;
    expect(trace.attempts).toHaveLength(2);
    expect(trace.attempts[0]).toMatchObject({ totalTokens: 0, outcome: "rate_limited" });
  });

  it("masks the account label and never stores a raw address", () => {
    startRoutingTrace("req-4", T0);
    recordRoutingAttempt("req-4", attempt({ account: "work@example.org" }));
    recordRoutingAttempt("req-4", attempt({ account: "Personal Account Name" }));
    finishRoutingTrace("req-4", "success", T0 + 500);

    const trace = getRoutingTrace("req-4")!;
    expect(trace.attempts[0].account).toBe("w***@example.org");
    expect(trace.attempts[1].account).toBe("P***");
    expect(JSON.stringify(trace)).not.toContain("work@example.org");
    expect(JSON.stringify(trace)).not.toContain("Personal Account Name");
  });

  it("never stores request bodies, credentials or raw error text", () => {
    startRoutingTrace("req-5", T0);
    recordRoutingAttempt("req-5", attempt({
      outcome: "error",
      error: "TOP_SECRET_ERROR_TEXT",
      body: "TOP_SECRET_REQUEST_BODY",
      apiKey: "sk-live-secret",
    } as any));
    finishRoutingTrace("req-5", "error", T0 + 100);

    const serialized = JSON.stringify(getRoutingTrace("req-5"));
    expect(serialized).not.toContain("TOP_SECRET");
    expect(serialized).not.toContain("sk-live-secret");
  });

  it("isolates concurrent similar requests by request id", () => {
    startRoutingTrace("req-a", T0);
    startRoutingTrace("req-b", T0);
    recordRoutingAttempt("req-a", attempt({ account: "a@example.org", outcome: "success" }));
    recordRoutingAttempt("req-b", attempt({ account: "b@example.org", outcome: "rate_limited", promptTokens: 0, completionTokens: 0 }));
    recordRoutingAttempt("req-b", attempt({ account: "b@example.org", outcome: "success" }));
    finishRoutingTrace("req-a", "success", T0 + 300);
    finishRoutingTrace("req-b", "success", T0 + 900);

    const a = getRoutingTrace("req-a")!;
    const b = getRoutingTrace("req-b")!;
    expect(a.attempts).toHaveLength(1);
    expect(b.attempts).toHaveLength(2);
    expect(a.attempts[0].account).toBe("a***@example.org");
    expect(b.attempts[0].account).toBe("b***@example.org");
    expect(b.fallbackCount).toBe(1);
  });

  it("keeps only the newest 100 traces and evicts the oldest first", () => {
    for (let i = 0; i < ROUTING_TRACE_CAPACITY + 5; i += 1) {
      startRoutingTrace(`req-${i}`, T0 + i);
      recordRoutingAttempt(`req-${i}`, attempt());
      finishRoutingTrace(`req-${i}`, "success", T0 + i + 10);
    }

    expect(getRoutingTrace("req-0")).toBeNull();
    expect(getRoutingTrace("req-4")).toBeNull();
    expect(getRoutingTrace("req-5")).not.toBeNull();
    expect(getRoutingTrace(`req-${ROUTING_TRACE_CAPACITY + 4}`)).not.toBeNull();
    expect(getRoutingTraces(Array.from({ length: ROUTING_TRACE_CAPACITY + 5 }, (_, i) => `req-${i}`)))
      .toHaveLength(ROUTING_TRACE_CAPACITY);
  });

  it("returns null for a request that has no trace instead of guessing", () => {
    expect(getRoutingTrace("missing")).toBeNull();
    expect(getRoutingTraces(["missing", ""])).toEqual([]);
  });

  it("starts empty again after a restart", async () => {
    startRoutingTrace("req-restart", T0);
    recordRoutingAttempt("req-restart", attempt());
    finishRoutingTrace("req-restart", "success", T0 + 100);
    expect(getRoutingTrace("req-restart")).not.toBeNull();

    vi.resetModules();
    const fresh = await import("@/server/quickPanel/routingTrace");
    expect(fresh.getRoutingTrace("req-restart")).toBeNull();
  });

  it("updates the token count once a streaming response settles", () => {
    startRoutingTrace("req-6", T0);
    recordRoutingAttempt("req-6", attempt({ outcome: "success", promptTokens: 0, completionTokens: 0 }));
    expect(getRoutingTrace("req-6")!.availableTokens).toBe(0);

    __test__.updateAttemptUsage("req-6", 1, { promptTokens: 1200, completionTokens: 300 });
    finishRoutingTrace("req-6", "success", T0 + 800);

    expect(getRoutingTrace("req-6")!.attempts[0].totalTokens).toBe(1500);
    expect(getRoutingTrace("req-6")!.availableTokens).toBe(1500);
  });

  it("normalizes an upstream status into a coarse attempt outcome", () => {
    expect(classifyAttemptOutcome(200)).toBe("success");
    expect(classifyAttemptOutcome(429)).toBe("rate_limited");
    expect(classifyAttemptOutcome(503)).toBe("unavailable");
    expect(classifyAttemptOutcome(502)).toBe("unavailable");
    expect(classifyAttemptOutcome(500)).toBe("error");
    expect(classifyAttemptOutcome(401)).toBe("error");
    expect(classifyAttemptOutcome(499)).toBe("aborted");
    expect(classifyAttemptOutcome(499, true)).toBe("aborted");
  });

  it("records no trace for an unknown request id instead of creating one", () => {
    recordRoutingAttempt("ghost", attempt());
    finishRoutingTrace("ghost", "success", T0);
    expect(getRoutingTrace("ghost")).toBeNull();
  });
});
