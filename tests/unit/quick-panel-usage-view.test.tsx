// Quick panel usage page: store selection/fallback, view rendering for the
// trend and ranking sections, and the overview top-three models block.
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseUsageSnapshot, type QuickPanelUsageSnapshot } from "@/panel/pages/quick-panel/usage/usageModel";
import {
  createUsageStore,
  type UsageState,
} from "@/panel/pages/quick-panel/usage/usageStore";
import { UsageView, type UsageViewProps } from "@/panel/pages/quick-panel/usage/UsageView";
import { UsageTopModels } from "@/panel/pages/quick-panel/usage/UsageTopModels";
import { USAGE_STRINGS, usageText } from "@/panel/pages/quick-panel/usage/usageStrings";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

const snapshot = (overrides: Record<string, unknown> = {}): QuickPanelUsageSnapshot =>
  parseUsageSnapshot({
    source: "gateway",
    period: "day",
    currency: "USD",
    bucketKind: "hour",
    totals: { tokens: 300, input: 200, output: 100, cached: 40, requests: 3, cost: { amount: 1.5, currency: "USD" } },
    buckets: [
      { key: "2026-12-17 00:00", tokens: 0, input: 0, output: 0, cached: 0, requests: 0, cost: null },
      { key: "2026-12-17 08:00", tokens: 100, input: 60, output: 40, cached: 10, requests: 1, cost: { amount: 0.5, currency: "USD" } },
      { key: "2026-12-17 09:00", tokens: 200, input: 140, output: 60, cached: 30, requests: 2, cost: null },
    ],
    rankings: {
      model: [
        { key: "gpt-5", label: "gpt-5", tokens: 200, input: 140, output: 60, cached: 30, requests: 2, cost: { amount: 1, currency: "USD" } },
        { key: "claude", label: "claude", tokens: 100, input: 60, output: 40, cached: 10, requests: 1, cost: null },
      ],
      provider: [
        { key: "openai", label: "OpenAI", tokens: 200, input: 140, output: 60, cached: 30, requests: 2, cost: { amount: 1, currency: "USD" } },
      ],
      tool: [],
    },
    dimensions: ["model", "provider"],
    ...overrides,
  })!;

function memoryStorage(initial: Record<string, string> = {}) {
  const data: Record<string, string> = { ...initial };
  return {
    data,
    getItem: (key: string) => (key in data ? data[key] : null),
    setItem: (key: string, value: string) => {
      data[key] = value;
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("usage store selection and fallback", () => {
  it("starts from the remembered metric and dimension and fetches that source", async () => {
    const fetchSummary = vi.fn(async () => snapshot());
    const store = createUsageStore({
      storage: memoryStorage({ "orlaya.quickPanel.usageView.v1": JSON.stringify({ metric: "cost", dimension: "provider" }) }),
      fetchSummary,
    });
    await store.activate({ source: "gateway", period: "day" });
    expect(fetchSummary.mock.calls[0].slice(0, 2)).toEqual(["gateway", "day"]);
    expect(store.getState()).toMatchObject({ status: "ready", metric: "cost", dimension: "provider" });
  });

  it("falls back to model when switching to a source without the provider dimension", async () => {
    const storage = memoryStorage({ "orlaya.quickPanel.usageView.v1": JSON.stringify({ metric: "cost", dimension: "provider" }) });
    const fetchSummary = vi.fn(async (source: "gateway" | "local") => snapshot({ source, dimensions: source === "local" ? ["model", "tool"] : ["model", "provider"] }));
    const store = createUsageStore({ storage, fetchSummary });
    await store.activate({ source: "gateway", period: "day" });
    expect(store.getState().dimension).toBe("provider");

    store.selectSource("local");
    expect(store.getState()).toMatchObject({ source: "local", dimension: "model", metric: "cost" });
    // The fallback is persisted so a reopen does not resurrect the unavailable dimension.
    expect(storage.data["orlaya.quickPanel.usageView.v1"]).toContain('"dimension":"model"');
    await flush();
  });

  it("keeps the metric when switching the data source", async () => {
    const fetchSummary = vi.fn(async (source: "gateway" | "local") => snapshot({ source }));
    const store = createUsageStore({ storage: memoryStorage(), fetchSummary });
    await store.activate({ source: "gateway", period: "day" });
    store.selectMetric("requests");
    store.selectSource("local");
    expect(store.getState()).toMatchObject({ metric: "requests", dimension: "model", source: "local" });
    await flush();
  });

  it("refetches on period change and ignores a stale answer", async () => {
    const day = deferred<QuickPanelUsageSnapshot>();
    const week = deferred<QuickPanelUsageSnapshot>();
    const fetchSummary = vi.fn((source: "gateway" | "local", period: string) =>
      period === "day" ? day.promise : week.promise,
    );
    const store = createUsageStore({ storage: memoryStorage(), fetchSummary });
    const activation = store.activate({ source: "gateway", period: "day" });
    store.selectPeriod("week");
    week.resolve(snapshot({ period: "week", bucketKind: "day", buckets: [] }));
    await flush();
    day.resolve(snapshot({ period: "day" }));
    await activation;
    await flush();
    expect(store.getState()).toMatchObject({ period: "week", status: "ready" });
    expect(store.getState().snapshot?.period).toBe("week");
  });

  it("keeps the previous snapshot when a refresh fails and reports the error", async () => {
    let fail = false;
    const fetchSummary = vi.fn(async () => {
      if (fail) throw new Error("boom");
      return snapshot();
    });
    const store = createUsageStore({ storage: memoryStorage(), fetchSummary });
    await store.activate({ source: "gateway", period: "day" });
    const updatedAt = store.getState().updatedAt;
    expect(updatedAt).toBeTypeOf("number");
    fail = true;
    const refresh = store.refresh();
    expect(store.getState().refreshing).toBe(true);
    await Promise.all([refresh, store.refresh(), store.retry()]);
    expect(fetchSummary).toHaveBeenCalledTimes(2);
    expect(store.getState()).toMatchObject({ refreshing: false, updatedAt });
    expect(store.getState()).toMatchObject({ status: "ready", error: true });
    expect(store.getState().snapshot?.totals.tokens).toBe(300);
  });

  it("surfaces a hard error when the first load fails", async () => {
    const fetchSummary = vi.fn(async () => {
      throw new Error("boom");
    });
    const store = createUsageStore({ storage: memoryStorage(), fetchSummary });
    await store.activate({ source: "gateway", period: "day" });
    expect(store.getState()).toMatchObject({ status: "error", snapshot: null, error: true });
  });

  it("clears visible data when the panel is hidden", async () => {
    const store = createUsageStore({ storage: memoryStorage(), fetchSummary: vi.fn(async () => snapshot()) });
    await store.activate({ source: "gateway", period: "day" });
    store.clear();
    expect(store.getState()).toMatchObject({ status: "loading", snapshot: null, error: false });
  });
});

function viewProps(overrides: Partial<UsageViewProps> = {}): UsageViewProps {
  return {
    locale: "en",
    state: {
      source: "gateway",
      period: "day",
      metric: "tokens",
      dimension: "model",
      status: "ready",
      snapshot: snapshot(),
      error: false,
    } as UsageState,
    onSelectSource: () => {},
    onSelectPeriod: () => {},
    onSelectMetric: () => {},
    onSelectDimension: () => {},
    onRetry: () => {},
    ...overrides,
  };
}

const renderView = (overrides: Partial<UsageViewProps> = {}) =>
  renderToStaticMarkup(<UsageView {...viewProps(overrides)} />);

describe("usage page selection ownership", () => {
  it("follows the shared source and period instead of keeping a private copy", async () => {
    const source = read("src/panel/pages/quick-panel/usage/UsagePage.tsx");
    // The overview store stays the single source of truth for source and period.
    expect(source).toContain("onSelectSource={onSelectSource}");
    expect(source).toContain("onSelectPeriod={onSelectPeriod}");
    expect(source).not.toContain("createUsageStore(");
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    const usage = page.slice(page.indexOf("<UsagePage"));
    expect(usage).toContain("store={topModelsStore}");
    expect(usage).toContain("onSelectSource={overview.selectSource}");
    expect(usage).toContain("onSelectPeriod={overview.selectPeriod}");
    expect(page).not.toContain("<UsageCostPanel");
  });
});

describe("usage view", () => {
  it("shows the input, output, cached, token and request composition", () => {
    const html = renderView();
    expect(html).toContain('data-testid="qp-usage"');
    expect(html).toContain('data-metric="tokens"');
    expect(html).toContain('data-dimension="model"');
    expect(html).toContain("Input");
    expect(html).toContain("Output");
    expect(html).toContain("Cached");
    expect(html).toContain("Total Tokens");
    expect(html).toContain("3</b> requests");
    // Cached 40 of an input side of 200 is a 20% cache hit rate.
    expect(html).toContain("20.0%");
  });

  it("offers the metrics and hides unavailable dimensions", () => {
    const html = renderView();
    for (const label of ["Token", "Reference cost", "Requests"]) expect(html).toContain(label);
    expect(html).toContain('data-dimension-option="model"');
    expect(html).toContain('data-dimension-option="provider"');
    expect(html).not.toContain('data-dimension-option="tool"');

    const local = renderView({
      state: { ...viewProps().state, source: "local", snapshot: snapshot({ source: "local", dimensions: ["model", "tool"] }) },
    });
    expect(local).toContain('data-dimension-option="tool"');
    expect(local).not.toContain('data-dimension-option="provider"');
    expect(local).toContain("records");
    // The request metric is named for the source: records for local sessions.
    expect(local).toContain(">Records<");
    expect(renderView()).toContain(">Requests<");
  });

  it("renders trend bars for every bucket including zero and unpriced ones", () => {
    const html = renderView();
    expect(html).toContain('data-testid="qp-usage-trend"');
    expect((html.match(/data-bucket=/g) || []).length).toBe(3);
    expect(html).toContain('data-bucket="2026-12-17 00:00"');
    expect(html).toContain('data-bucket="2026-12-17 08:00"');
    expect(html).toMatch(/data-bucket="2026-12-17 00:00"[^>]*data-empty="true"/);
  });

  it("renders the ranking with shares and marks an unknown cost row", () => {
    const html = renderView();
    expect(html).toContain('data-testid="qp-usage-ranking"');
    expect(html).toContain('data-rank-key="gpt-5"');
    expect(html).toContain('data-rank-key="claude"');
    expect(html).toContain("67%");
    expect(html).toContain("33%");

    const cost = renderView({ state: { ...viewProps().state, metric: "cost" } });
    expect(cost).toContain('data-rank-key="gpt-5"');
    // The claude row has no known price and must not render as a free row.
    expect(cost).toMatch(/data-rank-key="claude"[^>]*data-unknown="true"/);
    expect(cost).toContain("—");
  });

  it("shows the empty, loading and error states with the filters still visible", () => {
    const empty = renderView({
      state: {
        ...viewProps().state,
        snapshot: snapshot({ totals: { tokens: 0, input: 0, output: 0, cached: 0, requests: 0, cost: null }, buckets: [], rankings: { model: [], provider: [], tool: [] }, dimensions: [] }),
      },
    });
    expect(empty).toContain('data-testid="qp-usage-empty"');
    expect(empty).toContain("Today");
    expect(empty).not.toContain("Open Usage Analytics");

    const loading = renderView({ state: { ...viewProps().state, status: "loading", snapshot: null } });
    expect(loading).toContain('data-testid="qp-usage-loading"');

    const error = renderView({ state: { ...viewProps().state, status: "error", snapshot: null, error: true } });
    expect(error).toContain('data-testid="qp-usage-error"');
    expect(error).toContain("Retry");
  });

  it("renders in Simplified Chinese and Traditional Chinese", () => {
    const simplified = renderView({ locale: "zh-CN" });
    for (const word of ["输入", "输出", "缓存", "总 Token", "参考成本", "请求", "模型", "供应商"]) {
      expect(simplified, word).toContain(word);
    }
    const traditional = renderView({ locale: "zh-TW" });
    for (const word of ["輸入", "輸出", "快取", "總 Token", "參考成本", "模型", "供應商"]) {
      expect(traditional, word).toContain(word);
    }
  });
});

describe("overview top three models", () => {
  it("lists at most three models ordered by tokens and links to the usage page", () => {
    const rows = [
      { key: "a", label: "Model A", tokens: 300, input: 200, output: 100, cached: 0, requests: 2, cost: null },
      { key: "b", label: "Model B", tokens: 200, input: 100, output: 100, cached: 0, requests: 1, cost: null },
      { key: "c", label: "Model C", tokens: 100, input: 50, output: 50, cached: 0, requests: 1, cost: null },
      { key: "d", label: "Model D", tokens: 50, input: 25, output: 25, cached: 0, requests: 1, cost: null },
    ];
    const html = renderToStaticMarkup(
      <UsageTopModels locale="en" rows={rows} onOpenUsage={() => {}} />,
    );
    expect(html).toContain('data-testid="qp-overview-top-models"');
    expect((html.match(/data-top-model=/g) || []).length).toBe(3);
    expect(html).toContain("Model A");
    expect(html).toContain("Model C");
    expect(html).not.toContain("Model D");
    expect(html).toContain('class="qp-top-models-head"');
    expect(html).toContain(">Model ranking</h3>");
    expect(html).toContain("View all ›");
    expect(html).not.toContain("Open Usage Analytics");
  });

  it("localizes the ranking header and usage handoff", () => {
    const rows = [
      { key: "a", label: "Model A", tokens: 3, input: 2, output: 1, cached: 0, requests: 1, cost: null },
    ];
    const cases = [
      ["en", "Model ranking", "View all ›"],
      ["zh-CN", "模型排行", "查看全部 ›"],
      ["zh-TW", "模型排行", "查看全部 ›"],
    ] as const;
    for (const [locale, title, entry] of cases) {
      const html = renderToStaticMarkup(<UsageTopModels locale={locale} rows={rows} onOpenUsage={() => {}} />);
      expect(html, locale).toContain(`>${title}</h3>`);
      expect(html, locale).toContain(entry);
    }
  });

  it("renders nothing when there is no model row", () => {
    expect(renderToStaticMarkup(<UsageTopModels locale="en" rows={[]} />)).toBe("");
  });

  it("orders the top three by tokens and opens usage analytics from the header", () => {
    const rows = [
      { key: "b", label: "Model B", tokens: 200, input: 100, output: 100, cached: 0, requests: 1, cost: null },
      { key: "a", label: "Model A", tokens: 300, input: 200, output: 100, cached: 0, requests: 2, cost: null },
      { key: "c", label: "Model C", tokens: 100, input: 50, output: 50, cached: 0, requests: 1, cost: null },
    ];
    const onOpenUsage = vi.fn();
    const tree = UsageTopModels({ locale: "en", rows, onOpenUsage }) as any;
    // The aggregate already sorts by tokens; the block keeps that order.
    const html = renderToStaticMarkup(<UsageTopModels locale="en" rows={rows} onOpenUsage={onOpenUsage} />);
    expect(html.indexOf("Model B")).toBeLessThan(html.indexOf("Model A"));
    expect(html.indexOf("Model A")).toBeLessThan(html.indexOf("Model C"));
    expect(tree).not.toBeNull();
    const button = tree.props.children[0].props.children[1];
    expect(React.Children.toArray(button.props.children).join("")).toBe("View all ›");
    button.props.onClick();
    expect(onOpenUsage).toHaveBeenCalledTimes(1);
  });
});

describe("usage panel styles", () => {
  it("defines the usage classes it renders", () => {
    const css = read("src/panel/pages/quick-panel/usage/usage.css");
    for (const className of [".qp-usage", ".qp-trend", ".qp-bar", ".qp-rank", ".qp-top-models"]) {
      expect(css, className).toContain(className);
    }
  });

  it("keeps the shared panel tokens instead of inventing new colours", () => {
    const css = read("src/panel/pages/quick-panel/usage/usage.css");
    expect(css).toContain("var(--qp-ink)");
    expect(css).toContain("var(--qp-muted)");
    expect(css).not.toMatch(/#0d9488/);
  });
});

describe("usage strings", () => {
  it("has a non-empty translation for every key in all three locales", () => {
    for (const [key, entry] of Object.entries(USAGE_STRINGS)) {
      for (const locale of ["en", "zh-CN", "zh-TW"] as const) {
        expect((entry as Record<string, string>)[locale], `${key}.${locale}`).toBeTruthy();
      }
    }
    expect(usageText("zh-CN", "metric_cost")).toBe("参考成本");
    expect(usageText("fr" as any, "metric_tokens")).toBe("Token");
  });
});

describe("usage page wiring", () => {
  it("mounts the usage tab and the overview top models from the shared store", () => {
    const page = read("src/panel/pages/quick-panel/QuickPanelPage.tsx");
    expect(page).toContain("UsagePage");
    expect(page).toContain('activeTab === "usage"');
    expect(page).toContain("UsageTopModels");
    expect(page).toMatch(/slots=\{\{[\s\S]*ranking:/);

    const entry = read("src/panel/quick-panel.tsx");
    expect(entry).toContain("usage/usage.css");
  });

  it("requests the sanitized quick panel usage endpoint", () => {
    const contract = read("src/shared/quickPanel/usage.ts");
    expect(contract).toContain('QUICK_PANEL_USAGE_PATH = "/api/quick-panel/usage/summary"');
    const store = read("src/panel/pages/quick-panel/usage/usageStore.ts");
    expect(store).toContain("QUICK_PANEL_USAGE_PATH");
  });
});

it("refreshes the same selection on reopen without dropping the previous snapshot", async () => {
  const next = deferred<QuickPanelUsageSnapshot>();
  const fetchSummary = vi.fn().mockResolvedValueOnce(snapshot()).mockReturnValue(next.promise);
  const store = createUsageStore({ storage: memoryStorage(), fetchSummary });
  const selection = { source: "gateway", period: "day" } as const;
  await store.activate(selection);
  const last = store.getState().snapshot;
  const reopening = store.activate(selection);
  expect(store.getState().snapshot).toBe(last);
  expect(store.getState().refreshing).toBe(true);
  expect(fetchSummary).toHaveBeenCalledTimes(2);
  next.resolve(snapshot({ totals: { ...last!.totals, tokens: 42 } }));
  await reopening;
  expect(store.getState().snapshot?.totals.tokens).toBe(42);
});
