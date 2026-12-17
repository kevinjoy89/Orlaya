import { describe, it, expect } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { RoutingView, type RoutingViewProps } from "@/panel/pages/quick-panel/RoutingView";
import type { QuickPanelRoutingSnapshot } from "@/shared/quickPanel/routing";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

function snapshot(overrides: Partial<QuickPanelRoutingSnapshot> = {}): QuickPanelRoutingSnapshot {
  return {
    gateway: { port: 20129, apiBaseUrl: "http://127.0.0.1:20129/v1" },
    observedAt: "2026-12-17T04:00:00.000Z",
    inFlight: {
      total: 2,
      requests: [
        { model: "gpt-4o", provider: "openai", account: "w***@example.org", count: 2 },
      ],
    },
    period: {
      period: "day",
      mode: "calendar",
      startMs: 1,
      endMs: 2,
      successCount: 9,
      failureCount: 1,
      totalCount: 10,
      successRate: 0.9,
    },
    recent: [
      {
        id: "r1",
        traceId: null,
        timestamp: new Date(1_700_000_000_000 - 12_000).toISOString(),
        model: "gpt-4o",
        provider: "openai",
        status: "success",
        durationMs: 890,
        promptTokens: 100,
        completionTokens: 20,
        totalTokens: 120,
        account: "w***@example.org",
      },
      {
        id: "r2",
        traceId: null,
        timestamp: new Date(1_700_000_000_000 - 65_000).toISOString(),
        model: "claude-sonnet",
        provider: "anthropic",
        status: "error",
        durationMs: null,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        account: "p***@example.org",
      },
    ],
    ...overrides,
  };
}

function render(overrides: Partial<RoutingViewProps> = {}) {
  return renderToStaticMarkup(
    <RoutingView
      locale="en"
      connection="live"
      snapshot={snapshot()}
      now={1_700_000_000_000}
      {...overrides}
    />,
  );
}

describe("RoutingView live routing observation", () => {
  it("shows the actual port, copyable API address, in-flight count and explicit period statistics", () => {
    const html = render();
    expect(html).toContain("127.0.0.1:20129");
    expect(html).toContain("http://127.0.0.1:20129/v1");
    expect(html).toContain("Copy API address");
    expect(html).toContain("Copies the address only — never a key");
    expect(html).toContain("Today");
    expect(html).toContain("In progress");
    expect(html).toContain('data-testid="routing-inflight">2<');
    expect(html).toContain("Success rate");
    expect(html).toContain("90.00%");
    expect(html).toContain("1 failed");
    expect(html).toContain("Recent requests");
    expect(html).toContain("Orlaya gateway · latest 10");
    expect(html).not.toContain("sk-");
  });

  it("lists active concurrent requests with masked accounts and counts", () => {
    const html = render();
    expect(html).toContain('data-testid="routing-active"');
    expect(html).toContain("gpt-4o");
    expect(html).toContain("openai");
    expect(html).toContain("w***@example.org");
    expect(html).toContain("×2");
  });

  it("lists recent requests with model, provider, status, duration and tokens", () => {
    const html = render();
    expect(html).toContain('data-testid="routing-recent"');
    expect(html).toContain("gpt-4o");
    expect(html).toContain("claude-sonnet");
    expect(html).toContain("openai");
    expect(html).toContain("anthropic");
    expect(html).toContain("Success");
    expect(html).toContain("Failed");
    expect(html).toContain("890ms");
    expect(html).toMatch(/—/);
    expect(html).toContain("120 Token");
    expect(html).toContain("0 Token");
    expect(html).toContain("12s ago");
    expect(html).toContain('data-testid="routing-open-details"');
  });

  it("renders zero traffic with an unknown success rate and a clear empty state", () => {
    const zero = snapshot({
      inFlight: { total: 0, requests: [] },
      recent: [],
      period: {
        period: "day",
        mode: "calendar",
        startMs: 1,
        endMs: 2,
        successCount: 0,
        failureCount: 0,
        totalCount: 0,
        successRate: null,
      },
    });
    const html = render({ snapshot: zero });
    expect(html).toContain("No requests yet");
    expect(html).toContain("Requests routed through Orlaya will appear here");
    expect(html).toContain("—");
    expect(html).toContain("0 failed");
    expect(html).not.toContain('data-testid="routing-active"');
    expect(html).toContain("http://127.0.0.1:20129/v1");
  });

  it("highlights failures only when the period has failed requests", () => {
    const clean = render({
      snapshot: snapshot({
        period: {
          period: "day",
          mode: "calendar",
          startMs: 1,
          endMs: 2,
          successCount: 4,
          failureCount: 0,
          totalCount: 4,
          successRate: 1,
        },
      }),
    });
    expect(clean).toContain("100%");
    expect(clean).not.toMatch(/qp-bad[^"]*"[^>]*data-testid="routing-failures"/);
    expect(clean).toMatch(/data-testid="routing-failures"[^>]*class="[^"]*qp-muted/);

    const failing = render();
    expect(failing).toMatch(/data-testid="routing-failures"[^>]*class="[^"]*qp-bad/);
  });

  it("shows loading, offline and retry states without inventing data", () => {
    const loading = render({ connection: "connecting", snapshot: null });
    expect(loading).toContain("Loading routing data…");
    expect(loading).not.toContain("No requests yet");

    const offline = render({ connection: "offline", snapshot: null });
    expect(offline).toContain("Gateway unreachable");
    expect(offline).toContain("Waiting for the Orlaya gateway to respond");
    expect(offline).toContain('data-testid="routing-retry"');
  });

  it("keeps the last snapshot while reconnecting and shows a reconnection banner", () => {
    const html = render({ connection: "reconnecting" });
    expect(html).toContain("Connection lost · reconnecting…");
    expect(html).toContain("gpt-4o");
    expect(html).toContain("90.00%");
  });

  it("clears all visible routing data when the session is locked", () => {
    const html = render({ connection: "locked", snapshot: snapshot() });
    expect(html).toContain("Session expired");
    expect(html).not.toContain("gpt-4o");
    expect(html).not.toContain("90.00%");
    expect(html).not.toContain("http://127.0.0.1:20129/v1");
  });

  it("shows copied feedback on the copy button", () => {
    expect(render({ copied: true })).toContain("Copied");
    expect(render({ copied: false })).toContain("Copy API address");
  });

  it("renders localized routing copy in Simplified Chinese and Traditional Chinese", () => {
    const zh = render({ locale: "zh-CN" });
    for (const word of ["今天", "处理中", "成功率", "失败 1 次", "最近请求", "复制接入地址", "仅复制地址，不含密钥", "成功", "失败"]) {
      expect(zh, word).toContain(word);
    }
    const tw = render({ locale: "zh-TW" });
    for (const word of ["今天", "處理中", "成功率", "失敗 1 次", "最近請求", "複製連線位址", "僅複製位址，不含金鑰"]) {
      expect(tw, word).toContain(word);
    }
  });

  it("reserves a detail slot so per-attempt traces can expand rows later", () => {
    const withoutSlot = render();
    expect(withoutSlot).not.toContain("<details");
    expect(withoutSlot).toContain('data-trace-id=""');
    // Only a request that carries a recorded trace can expand; the slot renders
    // whatever the caller supplies for that trace.
    const traced = snapshot({
      recent: snapshot().recent.map((row) =>
        row.id === "r2"
          ? {
            ...row,
            traceId: "req-r2",
            trace: {
              requestId: "req-r2",
              startedAt: row.timestamp,
              finishedAt: row.timestamp,
              finalStatus: "error" as const,
              fallbackCount: 0,
              totalDurationMs: 0,
              availableTokens: 0,
              attempts: [],
            },
          }
          : row,
      ),
    });
    const withSlot = render({
      snapshot: traced,
      renderRequestDetail: (request) => <div data-testid="trace-slot">attempts for {request.id}</div>,
    });
    expect(withSlot).toContain("<details");
    expect(withSlot).toContain("attempts for r2");
    expect(withSlot).toContain('data-testid="trace-slot"');
    expect(withSlot).toContain('data-trace-id="req-r2"');
  });
});

describe("routing page wiring", () => {
  it("mounts the routing page only for the routing tab and reports lock expiry", () => {
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    expect(page).toContain('activeTab === "routing"');
    expect(page).toContain("<RoutingPage");
    expect(page).toContain("onUnauthorized");
    const routing = read("src/panel/pages/quick-panel/RoutingPage.tsx");
    expect(routing).toContain("useQuickPanelRouting");
    expect(routing).toContain("copyRoutingAddress");
    expect(routing).toContain("RoutingView");
  });

  it("keeps the feed on the controlled quick panel endpoints only", () => {
    const feed = read("src/panel/pages/quick-panel/routingFeed.ts");
    expect(feed).toContain("QUICK_PANEL_ROUTING_STREAM_PATH");
    expect(feed).toContain("QUICK_PANEL_ROUTING_SUMMARY_PATH");
    expect(feed).not.toContain("/api/usage/stream");
    expect(feed).toContain("visibilitychange");
    expect(feed).toContain("shared/quickPanel/routing");
  });
});
