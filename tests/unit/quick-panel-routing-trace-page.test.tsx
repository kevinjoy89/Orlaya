// Expanded trace end-to-end: the routing page renders the recorded attempt
// sequence of a request and keeps untraced rows collapsed.
import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RoutingView } from "@/panel/pages/quick-panel/RoutingView";
import { RoutingTraceDetail } from "@/panel/pages/quick-panel/RoutingTraceDetail";
import type { QuickPanelRoutingSnapshot, RoutingRecentRequest } from "@/shared/quickPanel/routing";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

function recent(overrides: Partial<RoutingRecentRequest> = {}): RoutingRecentRequest {
  return {
    id: "r1",
    traceId: null,
    trace: null,
    timestamp: "2026-12-17T03:59:56.530Z",
    model: "gpt-5.5",
    provider: "openai",
    status: "success",
    durationMs: 3470,
    promptTokens: 8000,
    completionTokens: 200,
    totalTokens: 8200,
    account: "c***@example.org",
    ...overrides,
  };
}

function traced(): RoutingRecentRequest {
  return recent({
    traceId: "req-1",
    trace: {
      requestId: "req-1",
      startedAt: "2026-12-17T03:59:56.530Z",
      finishedAt: "2026-12-17T04:00:00.000Z",
      finalStatus: "success",
      fallbackCount: 2,
      totalDurationMs: 3470,
      availableTokens: 8200,
      attempts: [
        { index: 1, model: "gpt-5.5", provider: "openai", account: "a***@example.org", outcome: "rate_limited", durationMs: 320, promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        { index: 2, model: "gpt-5.5", provider: "openai", account: "b***@example.org", outcome: "unavailable", durationMs: 810, promptTokens: 0, completionTokens: 0, totalTokens: 0 },
        { index: 3, model: "claude-opus", provider: "anthropic", account: "c***@example.org", outcome: "success", durationMs: 2340, promptTokens: 8000, completionTokens: 200, totalTokens: 8200 },
      ],
    },
  });
}

function snapshot(recentRows: RoutingRecentRequest[]): QuickPanelRoutingSnapshot {
  return {
    gateway: { port: 20129, apiBaseUrl: "http://127.0.0.1:20129/v1" },
    observedAt: "2026-12-17T04:00:00.000Z",
    inFlight: { total: 0, requests: [] },
    period: {
      period: "day",
      mode: "calendar",
      startMs: 1,
      endMs: 2,
      successCount: 1,
      failureCount: 0,
      totalCount: 1,
      successRate: 1,
    },
    recent: recentRows,
  };
}

function render(rows: RoutingRecentRequest[], locale = "en") {
  return renderToStaticMarkup(
    <RoutingView
      locale={locale as any}
      connection="live"
      snapshot={snapshot(rows)}
      now={Date.parse("2026-12-17T04:00:00.000Z")}
      renderRequestDetail={(request) => (
        <RoutingTraceDetail locale={locale as any} trace={request.trace ?? null} />
      )}
    />,
  );
}

/**
 * Slice the rendered page into one segment per recent request card. Each
 * segment runs from its own card opening tag to the next card, so assertions
 * about the expanded trace stay scoped to a single request.
 */
function cardSegments(html: string): string[] {
  const openings = [...html.matchAll(/<li[^>]*data-testid="routing-card"[^>]*>/g)];
  return openings.map((opening, index) => {
    const start = opening.index ?? 0;
    const next = openings[index + 1]?.index;
    return html.slice(start, next);
  });
}

describe("routing page expanded attempt trace", () => {
  it("expands a traced request into its numbered attempt sequence", () => {
    const html = render([traced()]);
    expect(html).toContain("<details");
    expect(html).toContain('data-trace-id="req-1"');
    expect(html).toContain('data-testid="routing-trace"');
    expect(html).toContain("2 fallbacks");
    expect(html).toContain("Rate limited");
    expect(html).toContain("Unavailable");
    expect(html).toContain("Success");
    expect(html).toMatch(/data-attempt-index="1"/);
    expect(html).toMatch(/data-attempt-index="3"/);
    expect(html).toContain("a***@example.org");
    expect(html).toContain("claude-opus");
  });

  it("keeps an untraced request collapsed instead of inventing attempts", () => {
    const html = render([recent()]);
    expect(html).not.toContain("<details");
    expect(html).not.toContain('data-testid="routing-trace"');
    expect(html).toContain('data-testid="routing-row"');
    expect(html).toContain('data-trace-id=""');
  });

  it("renders traced and untraced rows side by side without mixing them", () => {
    const html = render([traced(), recent({ id: "r2", timestamp: "2026-12-17T03:58:00.000Z" })]);
    expect(html.match(/<details/g) ?? []).toHaveLength(1);
    expect(html.match(/data-testid="routing-row"/g) ?? []).toHaveLength(1);
    expect(html).toContain('data-request-id="r2"');
  });

  it("localizes the expanded trace for Simplified and Traditional Chinese", () => {
    const zh = render([traced()], "zh-CN");
    for (const word of ["回退 2 次", "总耗时", "可用 Token", "限流", "不可用"]) {
      expect(zh, word).toContain(word);
    }
    const tw = render([traced()], "zh-TW");
    for (const word of ["回退 2 次", "總耗時", "可用 Token", "限流"]) {
      expect(tw, word).toContain(word);
    }
  });

  it("shows a failed request with a zero-token final attempt", () => {
    const failed = traced();
    failed.trace = {
      ...failed.trace!,
      finalStatus: "error",
      availableTokens: 0,
      attempts: failed.trace!.attempts.map((attempt) => ({ ...attempt, outcome: "error" as const, totalTokens: 0 })),
    };
    const html = render([failed]);
    expect(html).toContain('data-final-status="error"');
    expect(html).toContain("0 Token");
    expect(html).toMatch(/data-total-tokens="0"/);
  });
});

describe("routing request cards", () => {
  it("gives every recent request its own card and keeps the attempt sequence inside it", () => {
    const html = render([traced(), recent({ id: "r2", timestamp: "2026-12-17T03:58:00.000Z" })]);
    const cards = cardSegments(html);
    expect(cards).toHaveLength(2);
    expect(cards[0]).toContain("<details");
    expect(cards[0]).toContain('data-testid="routing-trace"');
    expect(cards[0]).toContain('data-testid="routing-trace-attempts"');
    expect(cards[0]).toMatch(/data-attempt-index="1"/);
    expect(cards[0]).toMatch(/data-attempt-index="3"/);
    expect(cards[1]).not.toContain('data-testid="routing-trace"');
  });

  it("draws a bordered rounded card and separates cards so expanded and collapsed rows cannot stick", () => {
    const css = read("src/panel/pages/quick-panel/routing.css");
    expect(css).toMatch(/\.qp-routing-list\s*\{[^}]*gap:\s*[1-9]/s);
    expect(css).toMatch(/\.qp-routing-card\s*\{[^}]*border:\s*1px solid/s);
    expect(css).toMatch(/\.qp-routing-card\s*\{[^}]*border-radius:/s);
    expect(css).not.toMatch(/\.qp-routing-list\s*>\s*li\s*\+\s*li\s*\{[^}]*border-top/s);
  });
});
