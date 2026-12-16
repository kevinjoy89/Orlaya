import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import OverviewCards from "@/panel/pages/dashboard/usage/components/OverviewCards";
import RequestDetailsTab from "@/panel/pages/dashboard/usage/components/RequestDetailsTab";
import { UsageCostCells } from "@/panel/pages/dashboard/usage/components/UsageCostCells";
import UsageTable from "@/panel/pages/dashboard/usage/components/UsageTable";
import { buildUsageCostChartSeries, type UsageCostSummary } from "@/shared/utils/usageMoney";

const totals = { requests: 1, reference: [], channel: [], legacy: [{ amount: 3, currency: "USD" as const }],
  savings: null, discount: null, comparableRequests: 0, legacyRequests: 1 };
const summary: UsageCostSummary = { currency: "USD", total: totals, byModel: [], byProvider: [], buckets: [] };

it("keeps recorded historical amounts in the original gateway estimate card", () => {
  const markup = renderToStaticMarkup(createElement(OverviewCards, { stats: { totalCost: 3 }, costSummary: summary }));
  expect(markup).toContain("$3.00");
  expect(markup).toContain("uc-kpi-band-gateway");
});

it.each([[1, "—"], [2, "0.7×"]])("shows only the ratio on the overview card with %i comparable requests out of two", (comparableRequests, expected) => {
  const markup = renderToStaticMarkup(createElement(OverviewCards, {
    stats: {},
    costSummary: { ...summary, total: { ...totals, requests: 2, comparableRequests, discount: 0.3 } },
  }));
  expect(markup).toContain(`Channel Cost Ratio ${expected}">Channel Cost — · <b>${expected}</b></span>`);
  expect(markup).not.toContain("Comparable requests");
});

it.each(["account", "apiKey", "endpoint"])("renders costs for the %s view without substituting a model total", (tableType) => {
  const markup = renderToStaticMarkup(createElement(UsageTable, {
    columns: [{ field: "name", label: "Name" }], groupedData: [{ groupKey: "Only this group", summary: {}, items: [] }],
    tableType, sortBy: "name", sortOrder: "asc", onToggleSort: () => {}, storageKey: "test", viewMode: "costs",
    costGroups: [{ key: "Only this group", label: "Only this group", totals }],
    renderSummaryCells: () => null, renderDetailCells: () => null, emptyMessage: "empty",
  }));
  expect(markup).toContain("$3.00");
  expect(markup).toContain('class="r uc-num uc-cost-ratio">—</td>');
  expect(markup).not.toContain("0 / 1");
});

it.each([[1, "—"], [2, "0.7×"]])("renders the grouped ratio with %i comparable requests out of two", (comparableRequests, expected) => {
  const markup = renderToStaticMarkup(createElement(UsageTable, {
    columns: [{ field: "name", label: "Name" }],
    groupedData: [{
      groupKey: "Model",
      summary: { costTotals: { ...totals, requests: 2, comparableRequests, discount: 0.3 } },
      items: [],
    }],
    tableType: "model", sortBy: "name", sortOrder: "asc", onToggleSort: () => {}, storageKey: "test", viewMode: "costs",
    renderSummaryCells: () => null, renderDetailCells: () => null, emptyMessage: "empty",
  }));
  expect(markup).toContain(expected === "—" ? 'uc-cost-ratio">—</td>' : `>${expected}</span></td>`);
  expect(markup).not.toContain(`${comparableRequests} / 2`);
});

it("includes cost headers in RequestDetailsTab and renders single-request cost cells", () => {
  const detailsMarkup = renderToStaticMarkup(createElement(RequestDetailsTab));
  expect(detailsMarkup).toContain("<th class=\"r\">Cost</th>");

  const cellMarkup = renderToStaticMarkup(createElement("table", null, createElement("tbody", null, createElement("tr", null,
    createElement(UsageCostCells, {
      pricing: {
        reference: { amount: 1, currency: "USD" },
        channel: { amount: 0.7, currency: "USD" },
        savings: { amount: 0.3, currency: "USD" },
        discount: 0.3,
        legacy: null,
        exchangeRate: { date: "2026-12-07", cnyPerUsd: 7 },
      },
    }),
  ))));
  expect(cellMarkup).toContain("$1.00");
  expect(cellMarkup).toContain("$0.70");
  expect(cellMarkup).toContain("0.7×");
});

it("formats single-day and cross-day hourly cost chart labels without colliding", () => {
  const singleDay = buildUsageCostChartSeries({
    ...summary,
    buckets: [{ key: "2026-12-07 09:00", label: "2026-12-07 09:00", totals: {
      requests: 1, reference: [{ amount: 2, currency: "USD" }], channel: [], legacy: [],
      savings: null, discount: null, comparableRequests: 0, legacyRequests: 0,
    } }],
  });
  expect(singleDay.isHourly).toBe(true);
  expect(singleDay.hasData).toBe(true);
  expect(singleDay.points[0].label).toBe("09:00");

  const crossDay = buildUsageCostChartSeries({
    ...summary,
    buckets: [
      { key: "2026-12-06 23:00", label: "2026-12-06 23:00", totals: {
        requests: 1, reference: [{ amount: 1, currency: "USD" }], channel: [], legacy: [],
        savings: null, discount: null, comparableRequests: 0, legacyRequests: 0,
      } },
      { key: "2026-12-07 23:00", label: "2026-12-07 23:00", totals: {
        requests: 1, reference: [{ amount: 2, currency: "USD" }], channel: [], legacy: [],
        savings: null, discount: null, comparableRequests: 0, legacyRequests: 0,
      } },
    ],
  });
  expect(crossDay.points.map((point) => point.label)).toEqual(["12-06 23:00", "12-07 23:00"]);
});
