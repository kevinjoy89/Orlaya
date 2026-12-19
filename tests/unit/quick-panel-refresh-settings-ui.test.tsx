import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  QuickPanelRefreshSettingsRows,
  readQuickPanelRefreshForm,
} from "@/shared/components/settings/QuickPanelRefreshSettings";
import { DEFAULT_QUICK_PANEL_REFRESH } from "@/panel/pages/quick-panel/refresh/refreshSettings";

const dict = (locale: string) =>
  JSON.parse(
    fs.readFileSync(
      path.join(process.cwd(), "..", "public", "i18n", "literals", `${locale}.json`),
      "utf8",
    ),
  );

const shell = (overrides: Record<string, unknown> = {}) => ({
  quickPanelAutoRefresh: true,
  trayUsageInterval: "30s",
  ...overrides,
});

describe("quick panel refresh settings form", () => {
  it("reads the preference from the shell settings snapshot", () => {
    expect(readQuickPanelRefreshForm({})).toEqual(DEFAULT_QUICK_PANEL_REFRESH);
    expect(readQuickPanelRefreshForm(shell({ quickPanelAutoRefresh: false }))).toEqual({
      autoRefresh: false,
      intervalSeconds: 30,
    });
    for (const value of ["15s", "30s", "60s", 15, "60"]) {
      expect(
        readQuickPanelRefreshForm(shell({ trayUsageInterval: value })).intervalSeconds,
        String(value),
      ).toBe(Number(String(value).replace("s", "")));
    }
  });

  it("renders an auto refresh switch and the four interval choices", () => {
    const html = renderToStaticMarkup(
      <QuickPanelRefreshSettingsRows
        shell={shell()}
        onSettingChange={() => {}}
      />,
    );
    // The rows reuse the tray section vocabulary so the settings modal shows
    // one label per preference, not two spellings of the same control
    expect(html).toContain("Auto refresh");
    expect(html).toContain("Refresh interval");
    expect(html).toContain('data-settings-switch="quickPanelAutoRefresh"');
    for (const value of ["15s", "30s", "1min", "5min"]) {
      expect(html).toContain(`data-settings-option="quick-panel-refresh-interval:${value}"`);
    }
    expect(html).toMatch(
      /data-settings-option="quick-panel-refresh-interval:30s"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-settings-option="quick-panel-refresh-interval:30s"/,
    );
  });

  it("keeps the interval editable while auto refresh is off", () => {
    const html = renderToStaticMarkup(
      <QuickPanelRefreshSettingsRows
        shell={shell({ quickPanelAutoRefresh: false, trayUsageInterval: "60s" })}
        onSettingChange={() => {}}
      />,
    );
    expect(html).toMatch(
      /data-settings-option="quick-panel-refresh-interval:1min"[^>]*aria-pressed="true"/,
    );
    expect(html).not.toMatch(/data-settings-option="quick-panel-refresh-interval:15s"[^>]*disabled/);
  });

  it("renders nothing without a shell bridge, matching the other shell-only sections", () => {
    const html = renderToStaticMarkup(
      <QuickPanelRefreshSettingsRows shell={undefined} onSettingChange={undefined} />,
    );
    expect(html).toBe("");
  });

  it("ships the localized copy in both translation dictionaries", () => {
    for (const locale of ["zh-CN", "zh-TW"]) {
      const strings = dict(locale);
      for (const key of [
        "Auto refresh",
        "Refresh the panel while it stays open",
        "Refresh interval",
        "Shared tray and quick panel refresh interval",
        "15 s",
        "30 s",
        "1 min",
        "5 min",
      ]) {
        expect(typeof strings[key], `${locale}: ${key}`).toBe("string");
        expect(strings[key], `${locale}: ${key}`).not.toBe(key);
        expect(/[\u4e00-\u9fff]/.test(strings[key]), `${locale}: ${key}`).toBe(true);
      }
    }
  });
});
