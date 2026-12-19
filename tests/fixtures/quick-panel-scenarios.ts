import {
  parseTraySummary,
  type OverviewSource,
  type OverviewPeriod,
} from "@/panel/pages/quick-panel/overview";
import type { UsageOverviewState } from "@/panel/pages/quick-panel/overviewStore";
import type { OverviewSlots } from "@/panel/pages/quick-panel/OverviewPage";
import type { ReminderInput } from "@/panel/pages/quick-panel/watchlist/reminders";
import type { QuickPanelStatus } from "@/panel/pages/quick-panel/session";
import type { RoutingRequestTrace } from "@/shared/quickPanel/routingTrace";

export type QuickPanelFixtureName =
  | "quotaDepleted"
  | "noData"
  | "refreshFailed"
  | "gatewayOffline"
  | "sessionExpired"
  | "routingFallback";

type OverviewFixture = {
  kind: "overview";
  state: UsageOverviewState;
  slots?: OverviewSlots;
};

type PanelFixture = {
  kind: "panel";
  status: Extract<QuickPanelStatus, "offline" | "locked">;
};

type QuotaFixture = {
  kind: "quota";
  items: ReminderInput[];
};

type RoutingFixture = {
  kind: "routing";
  trace: RoutingRequestTrace;
};

export type QuickPanelFixture = OverviewFixture | PanelFixture | QuotaFixture | RoutingFixture;

const PERIOD: OverviewPeriod = "day";
const SOURCE: OverviewSource = "gateway";

type QuickPanelFixtureSet = Record<QuickPanelFixtureName, QuickPanelFixture>;

function summary() {
  return parseTraySummary({
    day: { requests: 3, prompt: 180, completion: 60, cached: 40, errors: 1 },
    week: { requests: 3, prompt: 180, completion: 60, cached: 40, errors: 1 },
    month: { requests: 3, prompt: 180, completion: 60, cached: 40, errors: 1 },
    year: { requests: 3, prompt: 180, completion: 60, cached: 40, errors: 1 },
    all: { requests: 3, prompt: 180, completion: 60, cached: 40, errors: 1 },
  })!;
}

function overviewState(anchor: number, overrides: Partial<UsageOverviewState> = {}): UsageOverviewState {
  return {
    source: SOURCE,
    period: PERIOD,
    status: "ready",
    summary: summary(),
    summarySource: SOURCE,
    error: false,
    updatedAt: anchor,
    refreshing: false,
    ...overrides,
  };
}

const QUOTA_ITEM: ReminderInput = {
  id: "fixture-depleted",
  enabled: true,
  quotaCapable: true,
  source: "provider",
  worstPercent: 0,
  level: "depleted",
  providerLabel: "Fixture Provider",
  accountLabel: "f***@example.org",
};

function routingTrace(anchor: number): RoutingRequestTrace {
  return {
    requestId: "fixture-routing-fallback",
    startedAt: new Date(anchor).toISOString(),
    finishedAt: new Date(anchor + 3470).toISOString(),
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
  };
}

/** Stable user-visible states for acceptance tests and browser fixture setup. */
export function createQuickPanelFixtures(anchor = Date.now()): QuickPanelFixtureSet {
  return {
    quotaDepleted: { kind: "quota", items: [QUOTA_ITEM] },
    noData: {
      kind: "overview",
      state: overviewState(anchor, {
        summary: parseTraySummary({ day: { requests: 0, prompt: 0, completion: 0, cached: 0, errors: 0 } }),
      }),
    },
    refreshFailed: {
      kind: "overview",
      state: overviewState(anchor, { error: true }),
    },
    gatewayOffline: { kind: "panel", status: "offline" },
    sessionExpired: { kind: "panel", status: "locked" },
    routingFallback: { kind: "routing", trace: routingTrace(anchor) },
  };
}

export const QUICK_PANEL_FIXTURE_ANCHOR = Date.now();
export const QUICK_PANEL_FIXTURES = createQuickPanelFixtures(QUICK_PANEL_FIXTURE_ANCHOR);

export function quickPanelFixture(name: QuickPanelFixtureName): QuickPanelFixture {
  return QUICK_PANEL_FIXTURES[name];
}
