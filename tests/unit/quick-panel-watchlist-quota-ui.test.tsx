import { describe, expect, it, vi } from "vitest";
import React from "react";
import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QuotaStarButton, QuotaView, type QuotaViewProps } from "@/panel/pages/quick-panel/quota/QuotaView";
import { buildQuotaItems } from "@/panel/pages/quick-panel/quota/model";

const NOW = Date.parse("2026-12-17T00:00:00.000Z");
const FUTURE = "2026-12-17T05:00:00.000Z";

function item(id: string, percent: number, extra: Record<string, unknown> = {}) {
  const [built] = buildQuotaItems([{
    connection: {
      id,
      provider: "claude",
      authType: "oauth",
      name: `Account ${id}`,
      isActive: true,
    } as any,
    quota: {
      noteType: "none",
      quotas: [{ name: "session", remainingPercentage: percent, remaining: percent, resetAt: FUTURE }],
    },
  }]);
  return built;
}

function render(props: Partial<QuotaViewProps> = {}) {
  return renderToStaticMarkup(
    <QuotaView
      locale="en"
      accounts={[]}
      filter="all"
      onFilterChange={() => {}}
      now={NOW}
      {...props}
    />,
  );
}

function textContent(html: string): string {
  return html.replace(/<[^>]+>/g, "");
}

function authItem(id: string) {
  const [built] = buildQuotaItems([{
    connection: {
      id,
      provider: "claude",
      authType: "oauth",
      name: `Account ${id}`,
      isActive: true,
    } as any,
    quota: { noteType: "auth", quotas: [] },
  }]);
  return built;
}

describe("quota page stars", () => {
  it("renders a star toggle per project and reflects the persisted stars", () => {
    const html = render({
      accounts: [item("a", 40), item("b", 8)],
      stars: ["b"],
      onToggleStar: () => {},
    });
    expect(html).toContain('data-testid="qp-quota-watchlist"');
    expect(html).toContain('data-quota-star="a"');
    expect(html).toContain('data-quota-star="b"');
    expect(html).toMatch(/data-quota-star="b"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-quota-star="b"/);
    expect(html).toMatch(/data-quota-star="a"[^>]*aria-pressed="false"|aria-pressed="false"[^>]*data-quota-star="a"/);
    expect(html).toContain("Star this project");
    expect(html).toContain("Remove star");
  });

  it("puts the remaining quota watchline below the filter bar", () => {
    const html = render({ accounts: [item("a", 40)], stars: [] });
    const filters = html.indexOf('class="qp-quota-toolbar"');
    const watchline = html.indexOf('data-testid="qp-quota-watchlist"');
    expect(filters).toBeGreaterThanOrEqual(0);
    expect(watchline).toBeGreaterThan(filters);
    expect(textContent(html)).toContain("Remaining quota · Reset countdown");
  });

  it("merges the active watch scope with the lowest remaining quota", () => {
    const defaultScope = render({ accounts: [item("a", 40), item("b", 18)], stars: [] });
    expect(textContent(defaultScope)).toContain(
      "Watching all by default · Lowest remaining 18%",
    );
    const starredScope = render({ accounts: [item("a", 40), item("b", 18)], stars: ["a", "b"] });
    expect(textContent(starredScope)).toContain(
      "Watching 2 projects · Lowest remaining 18%",
    );
  });

  it("keeps every project visible while the scope is narrowed by stars", () => {
    const html = render({ accounts: [item("a", 40), item("b", 8)], stars: ["b"] });
    expect(html).toContain('data-quota-id="a"');
    expect(html).toContain('data-quota-id="b"');
  });

  it("counts only projects inside the watch scope when stars are active", () => {
    const html = render({
      accounts: [item("a", 40), item("b", 18), item("c", 60), authItem("auth")],
      stars: ["a", "b", "auth"],
      locale: "zh-CN",
    });
    expect(textContent(html)).toContain("已关注 2 项 · 最低剩余额度 18%");
  });

  it("shows unknown for the lowest remaining quota when nothing is comparable", () => {
    const html = render({ accounts: [], stars: [] });
    expect(html).toContain('data-testid="qp-quota-watch-summary"');
    expect(textContent(html)).toContain("Watching all by default · Lowest remaining Unknown");
    expect(html).not.toContain("0%");
    expect(textContent(render({ accounts: [], stars: [], locale: "zh-CN" }))).toContain(
      "默认关注全部 · 最低剩余额度 未知",
    );
  });

  it("localizes the watchline in Simplified and Traditional Chinese", () => {
    const zh = render({ accounts: [item("a", 18)], stars: [], locale: "zh-CN" });
    expect(textContent(zh)).toContain("剩余额度 · 重置倒计时");
    expect(textContent(zh)).toContain("默认关注全部 · 最低剩余额度 18%");

    const tw = render({ accounts: [item("a", 18), item("b", 30)], stars: ["a", "b"], locale: "zh-TW" });
    expect(textContent(tw)).toContain("剩餘額度 · 重設倒數計時");
    expect(textContent(tw)).toContain("已關注 2 項 · 最低剩餘額度 18%");
  });

  it("surfaces a star save failure without dropping the toggle", () => {
    const html = render({
      accounts: [item("a", 40)],
      stars: [],
      starError: true,
    });
    expect(html).toContain('data-testid="qp-quota-star-error"');
    expect(html).toContain("Couldn&#x27;t save the star");
    expect(html).toContain('data-quota-star="a"');
  });

  it("calls back with the toggled project id", () => {
    const onToggleStar = vi.fn();
    const tree = QuotaStarButton({
      id: "a",
      starred: false,
      locale: "en",
      onToggle: onToggleStar,
    }) as ReactElement;
    tree.props.onClick();
    expect(onToggleStar).toHaveBeenCalledWith("a");
  });
});
