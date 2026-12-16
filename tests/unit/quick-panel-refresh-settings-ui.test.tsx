import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  QuickPanelRefreshSettingsRows,
  readQuickPanelRefreshForm,
} from "@/shared/components/settings/QuickPanelRefreshSettings";
import {
  DEFAULT_QUICK_PANEL_REFRESH,
  readQuickPanelRefreshSettings,
} from "@/panel/pages/quick-panel/refresh/refreshSettings";

const dict = (locale: string) =>
  JSON.parse(
    fs.readFileSync(
      path.join(process.cwd(), "..", "public", "i18n", "literals", `${locale}.json`),
      "utf8",
    ),
  );

describe("quick panel refresh settings form", () => {
  it("reads the panel refresh preference from the gateway settings payload", () => {
    expect(readQuickPanelRefreshForm({})).toEqual(DEFAULT_QUICK_PANEL_REFRESH);
    expect(
      readQuickPanelRefreshForm({ quickPanelAutoRefresh: false, quickPanelRefreshInterval: 60 }),
    ).toEqual({ autoRefresh: false, intervalSeconds: 60 });
    expect(readQuickPanelRefreshSettings({})).toEqual(DEFAULT_QUICK_PANEL_REFRESH);
  });

  it("renders an auto refresh switch and the three interval choices", () => {
    const html = renderToStaticMarkup(
      <QuickPanelRefreshSettingsRows
        settings={{ autoRefresh: true, intervalSeconds: 30 }}
        onChange={() => {}}
      />,
    );
    expect(html).toContain("Automatic refresh");
    expect(html).toContain('data-settings-switch="quickPanelAutoRefresh"');
    for (const seconds of [15, 30, 60]) {
      expect(html).toContain(`data-settings-option="quick-panel-refresh:${seconds}"`);
    }
    expect(html).toMatch(
      /data-settings-option="quick-panel-refresh:30"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-settings-option="quick-panel-refresh:30"/,
    );
  });

  it("keeps the interval visible but disabled while auto refresh is off", () => {
    const html = renderToStaticMarkup(
      <QuickPanelRefreshSettingsRows
        settings={{ autoRefresh: false, intervalSeconds: 60 }}
        onChange={() => {}}
      />,
    );
    expect(html).toMatch(/data-settings-option="quick-panel-refresh:60"[^>]*aria-pressed="true"/);
    expect(html).toMatch(/data-settings-option="quick-panel-refresh:15"[^>]*disabled/);
  });

  it("ships the localized copy in both translation dictionaries", () => {
    for (const locale of ["zh-CN", "zh-TW"]) {
      const strings = dict(locale);
      for (const key of [
        "Automatic refresh",
        "Refresh the quick panel while it is visible",
        "Refresh interval",
        "How often the quick panel reloads usage, quota and routing data",
        "15 s",
        "30 s",
        "60 s",
        "The menu bar keeps its own refresh interval",
      ]) {
        expect(typeof strings[key], `${locale}: ${key}`).toBe("string");
        expect(strings[key], `${locale}: ${key}`).not.toBe(key);
        expect(/[\u4e00-\u9fff]/.test(strings[key]), `${locale}: ${key}`).toBe(true);
      }
    }
  });
});
