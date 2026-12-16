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

  it("says which watch scope is active", () => {
    const defaultScope = render({ accounts: [item("a", 40)], stars: [] });
    expect(defaultScope).toContain("Watching all enabled projects");
    const starredScope = render({ accounts: [item("a", 40)], stars: ["a"] });
    expect(starredScope).toContain("Watching starred projects only");
  });

  it("keeps every project visible while the scope is narrowed by stars", () => {
    const html = render({ accounts: [item("a", 40), item("b", 8)], stars: ["b"] });
    expect(html).toContain('data-quota-id="a"');
    expect(html).toContain('data-quota-id="b"');
  });

  it("reports the lowest remaining quota of the watch scope", () => {
    const html = render({ accounts: [item("a", 40), item("b", 8)], stars: ["a"] });
    expect(html).toContain('data-testid="qp-quota-lowest"');
    expect(html).toContain("Lowest remaining");
    expect(html).toContain("40%");
  });

  it("shows unknown for the lowest remaining quota when nothing is comparable", () => {
    const html = render({ accounts: [], stars: [] });
    expect(html).toContain('data-testid="qp-quota-lowest"');
    expect(html).toContain("Unknown");
    expect(html).not.toContain("0%");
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
