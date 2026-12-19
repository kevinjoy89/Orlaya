// Expanded per-request routing trace in the quick panel routing page.
//
// The detail view only renders what the gateway recorded: final status,
// fallback count, total duration and available tokens, then one numbered row
// per real attempt. Rows without a trace stay collapsed without detail.
import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RoutingTraceDetail } from "@/panel/pages/quick-panel/RoutingTraceDetail";
import {
  routingTraceText,
  ROUTING_TRACE_STRINGS,
  routingAttemptOutcomeLabel,
} from "@/panel/pages/quick-panel/routingTraceStrings";
import { formatTraceTokens } from "@/panel/pages/quick-panel/routingTraceFormat";
import type { RoutingRequestTrace } from "@/shared/quickPanel/routing";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

const LOCALES = ["en", "zh-CN", "zh-TW"] as const;

function trace(overrides: Partial<RoutingRequestTrace> = {}): RoutingRequestTrace {
  return {
    requestId: "req-1",
    startedAt: "2026-12-17T03:59:56.530Z",
    finishedAt: "2026-12-17T04:00:00.000Z",
    finalStatus: "success",
    fallbackCount: 2,
    totalDurationMs: 3470,
    availableTokens: 8200,
    attempts: [
      {
        index: 1,
        model: "gpt-5.5",
        provider: "openai",
        account: "a***@example.org",
        outcome: "rate_limited",
        durationMs: 320,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      },
      {
        index: 2,
        model: "gpt-5.5",
        provider: "openai",
        account: "b***@example.org",
        outcome: "unavailable",
        durationMs: 810,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
      },
      {
        index: 3,
        model: "claude-opus",
        provider: "anthropic",
        account: "c***@example.org",
        outcome: "success",
        durationMs: 2340,
        promptTokens: 8000,
        completionTokens: 200,
        totalTokens: 8200,
      },
    ],
    ...overrides,
  };
}

function render(props: Partial<React.ComponentProps<typeof RoutingTraceDetail>> = {}) {
  return renderToStaticMarkup(<RoutingTraceDetail locale="en" trace={trace()} {...props} />);
}

describe("routing trace strings", () => {
  it("has a non-empty translation for every key in all three locales", () => {
    for (const [key, entry] of Object.entries(ROUTING_TRACE_STRINGS)) {
      for (const locale of LOCALES) {
        expect((entry as Record<string, string>)[locale], `${key}.${locale}`).toBeTruthy();
      }
    }
  });

  it("localizes the summary labels and normalizes attempt outcomes", () => {
    expect(routingTraceText("en", "fallbackCount", { count: 2 })).toBe("2 fallbacks");
    expect(routingTraceText("zh-CN", "fallbackCount", { count: 2 })).toBe("回退 2 次");
    expect(routingTraceText("zh-TW", "fallbackCount", { count: 2 })).toBe("回退 2 次");
    expect(routingTraceText("en", "totalDuration")).toBe("Total");
    expect(routingTraceText("zh-CN", "availableTokens")).toBe("可用 Token");

    expect(routingAttemptOutcomeLabel("en", "rate_limited")).toBe("Rate limited");
    expect(routingAttemptOutcomeLabel("en", "unavailable")).toBe("Unavailable");
    expect(routingAttemptOutcomeLabel("zh-CN", "rate_limited")).toBe("限流");
    expect(routingAttemptOutcomeLabel("zh-CN", "unavailable")).toBe("不可用");
    expect(routingAttemptOutcomeLabel("zh-CN", "success")).toBe("成功");
    expect(routingAttemptOutcomeLabel("zh-CN", "error")).toBe("失败");
    expect(routingAttemptOutcomeLabel("zh-CN", "aborted")).toBe("已中断");
  });

  it("formats the available token count with the shared compact unit", () => {
    expect(formatTraceTokens(0)).toBe("0 Token");
    expect(formatTraceTokens(8200)).toBe("8.2K Token");
    expect(formatTraceTokens(-1)).toBe("0 Token");
  });
});

describe("RoutingTraceDetail", () => {
  it("summarizes the final status, fallback count, total duration and available tokens", () => {
    const html = render();
    expect(html).toContain('data-testid="routing-trace"');
    expect(html).toContain('data-final-status="success"');
    expect(html).toContain("2 fallbacks");
    expect(html).toContain("3.47s");
    expect(html).toContain("8.2K Token");
  });

  it("lists every attempt in order with model, provider, masked account, outcome and duration", () => {
    const html = render();
    expect(html).toContain('data-testid="routing-trace-attempts"');
    const order = ["gpt-5.5", "claude-opus", "anthropic", "c***@example.org"];
    const positions = order.map((text) => html.indexOf(text));
    expect(positions.every((p) => p >= 0)).toBe(true);
    expect(html.indexOf("a***@example.org")).toBeLessThan(html.indexOf("b***@example.org"));
    expect(html.indexOf("b***@example.org")).toBeLessThan(html.indexOf("c***@example.org"));
    expect(html).toContain("Rate limited");
    expect(html).toContain("Unavailable");
    expect(html).toContain("Success");
    expect(html).toContain("320ms");
    expect(html).toContain("810ms");
    expect(html).toContain("2.34s");
    expect(html).toMatch(/data-attempt-index="1"/);
    expect(html).toMatch(/data-attempt-index="2"/);
    expect(html).toMatch(/data-attempt-index="3"/);
  });

  it("shows each recorded attempt's token count inside the expanded card", () => {
    const html = render();
    expect(html).toContain('data-attempt-index="3"');
    expect(html).toMatch(/class="qp-routing-trace-attempt-tokens">0 Token</);
    expect(html).toMatch(/class="qp-routing-trace-attempt-tokens">8\.2K Token</);
  });

  it("keeps zero-token failed attempts visible instead of hiding them", () => {
    const html = render();
    const zeroRows = html.match(/data-total-tokens="0"/g) || [];
    expect(zeroRows.length).toBe(2);
  });

  it("shows an error request as failed with its attempts intact", () => {
    const html = render({
      trace: trace({
        finalStatus: "error",
        availableTokens: 0,
        attempts: trace().attempts.map((attempt) => ({ ...attempt, outcome: "error" as const, totalTokens: 0 })),
      }),
    });
    expect(html).toContain('data-final-status="error"');
    expect(html).toContain("Failed");
    expect(html).toContain("0 Token");
  });

  it("renders localized labels in Simplified and Traditional Chinese", () => {
    const zh = render({ locale: "zh-CN" });
    for (const word of ["回退 2 次", "总耗时", "可用 Token", "限流", "不可用", "成功"]) {
      expect(zh, word).toContain(word);
    }
    const tw = render({ locale: "zh-TW" });
    for (const word of ["回退 2 次", "總耗時", "可用 Token", "限流", "不可用", "成功"]) {
      expect(tw, word).toContain(word);
    }
  });

  it("renders nothing when the request has no recorded trace", () => {
    expect(render({ trace: null })).toBe("");
  });

  it("renders a single-attempt request without a fallback count", () => {
    const html = render({
      trace: trace({ fallbackCount: 0, attempts: [trace().attempts[2]] }),
    });
    expect(html).not.toContain("2 fallbacks");
    expect(html).toMatch(/data-attempt-index="3"/);
  });
});

describe("routing trace styles", () => {
  it("draws a padded rounded tinted block with a dark-theme variant and no summary rule", () => {
    const css = read("src/panel/pages/quick-panel/routingTrace.css");
    expect(css).toMatch(/\.qp-routing-trace\s*\{[^}]*padding:/s);
    expect(css).toMatch(/\.qp-routing-trace\s*\{[^}]*border-radius:/s);
    expect(css).toMatch(/\.qp-routing-trace\s*\{[^}]*background:/s);
    expect(css).toContain("html.dark .qp-routing-trace");
    expect(css).toMatch(/\.qp-routing-trace-attempt\s*\{[^}]*border-top:\s*none/s);
    expect(css).toMatch(/\.qp-routing-trace-attempt\s*\{[^}]*text-align:\s*right/s);
  });
});
