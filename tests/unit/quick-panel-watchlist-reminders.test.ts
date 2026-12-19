import { describe, expect, it } from "vitest";
import {
  MAX_OVERVIEW_REMINDERS,
  buildOverviewReminders,
  type ReminderInput,
} from "@/panel/pages/quick-panel/watchlist/reminders";
import { resolveWatchScope } from "@/panel/pages/quick-panel/watchlist/model";

function item(
  id: string,
  options: {
    enabled?: boolean;
    percent?: number | null;
    level?: ReminderInput["level"];
    providerLabel?: string;
    accountLabel?: string | null;
  } = {},
): ReminderInput {
  const percent = options.percent === undefined ? 50 : options.percent;
  return {
    id,
    enabled: options.enabled !== false,
    quotaCapable: true,
    source: "provider",
    worstPercent: percent,
    level: options.level || (percent === null ? "unknown" : "normal"),
    providerLabel: options.providerLabel || id,
    accountLabel: options.accountLabel === undefined ? null : options.accountLabel,
  };
}

describe("overview quota reminders", () => {
  it("shows at most three reminders", () => {
    const reminders = buildOverviewReminders(
      [
        item("a", { percent: 0, level: "depleted" }),
        item("b", { percent: 5, level: "tight" }),
        item("c", { percent: 20, level: "attention" }),
        item("d", { percent: 25, level: "attention" }),
      ],
      [],
    );
    expect(MAX_OVERVIEW_REMINDERS).toBe(3);
    expect(reminders.entries).toHaveLength(3);
    expect(reminders.entries.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
  });

  it("orders reminders by severity before percentage", () => {
    const reminders = buildOverviewReminders(
      [
        item("attention", { percent: 12, level: "attention" }),
        item("auth", { percent: null, level: "auth" }),
        item("tight", { percent: 8, level: "tight" }),
        item("depleted", { percent: 0, level: "depleted" }),
      ],
      [],
    );
    expect(reminders.entries.map((entry) => entry.id)).toEqual([
      "depleted",
      "tight",
      "auth",
    ]);
  });

  it("collapses a healthy scope into one compressed row", () => {
    const reminders = buildOverviewReminders(
      [
        item("a", { percent: 80, level: "normal" }),
        item("b", { percent: 95, level: "normal" }),
      ],
      [],
    );
    expect(reminders.mode).toBe("healthy");
    expect(reminders.entries).toEqual([]);
    expect(reminders.summary).toEqual({ count: 2, lowestPercent: 80 });
  });

  it("hides itself when the scope has no data", () => {
    expect(buildOverviewReminders([], []).mode).toBe("hidden");
    const unknownOnly = buildOverviewReminders(
      [item("a", { percent: null, level: "unknown" })],
      [],
    );
    expect(unknownOnly.mode).toBe("hidden");
    expect(unknownOnly.entries).toEqual([]);
    expect(unknownOnly.summary).toBeNull();
  });

  it("ignores projects outside the watch scope", () => {
    const reminders = buildOverviewReminders(
      [
        item("starred", { percent: 60, level: "normal" }),
        item("other", { percent: 0, level: "depleted" }),
      ],
      ["starred"],
    );
    expect(reminders.mode).toBe("healthy");
    expect(reminders.entries).toEqual([]);
    expect(reminders.summary).toEqual({ count: 1, lowestPercent: 60 });
  });

  it("keeps an unknown starred project out of the reminder list", () => {
    const reminders = buildOverviewReminders(
      [
        item("starred", { percent: null, level: "unknown" }),
        item("other", { percent: 0, level: "depleted" }),
      ],
      ["starred"],
    );
    expect(reminders.mode).toBe("hidden");
  });

  it("shows reminders as soon as one watched project needs attention", () => {
    const reminders = buildOverviewReminders(
      [
        item("ok", { percent: 90, level: "normal" }),
        item("low", { percent: 4, level: "tight" }),
      ],
      [],
    );
    expect(reminders.mode).toBe("reminders");
    expect(reminders.entries.map((entry) => entry.id)).toEqual(["low"]);
    expect(reminders.summary).toBeNull();
  });

  it("reports the lowest remaining quota of the whole watch scope", () => {
    const items = [
      item("a", { percent: 60, level: "normal" }),
      item("b", { percent: 9, level: "tight" }),
      item("c", { percent: null, level: "unknown" }),
    ];
    const reminders = buildOverviewReminders(items, []);
    expect(reminders.lowest.status).toBe("known");
    expect(reminders.lowest.percent).toBe(9);
    expect(reminders.watchedCount).toBe(3);
  });

  it("agrees with the resolved scope on which projects are watched", () => {
    const items = [item("a"), item("b", { enabled: false }), item("c")];
    const scope = resolveWatchScope(items, []);
    const reminders = buildOverviewReminders(items, []);
    expect(reminders.watchedCount).toBe(scope.watched.length);
  });
});
