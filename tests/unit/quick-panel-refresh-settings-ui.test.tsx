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
  quickPanelRefreshInterval: "30s",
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
        readQuickPanelRefreshForm(shell({ quickPanelRefreshInterval: value })).intervalSeconds,
        String(value),
      ).toBe(Number(String(value).replace("s", "")));
    }
  });

  it("renders an auto refresh switch and the three interval choices", () => {
    const html = renderToStaticMarkup(
      <QuickPanelRefreshSettingsRows
        shell={shell()}
        onSettingChange={() => {}}
      />,
    );
    // The rows reuse the tray section vocabulary so the settings modal shows
    // one label per preference, not two spellings of the same control
    expect(html).toContain("Auto refresh");
    expect(html).toContain("Auto refresh interval");
    expect(html).toContain('data-settings-switch="quickPanelAutoRefresh"');
    for (const seconds of [15, 30, 60]) {
      expect(html).toContain(`data-settings-option="quick-panel-refresh-interval:${seconds}s"`);
    }
    expect(html).toMatch(
      /data-settings-option="quick-panel-refresh-interval:30s"[^>]*aria-pressed="true"|aria-pressed="true"[^>]*data-settings-option="quick-panel-refresh-interval:30s"/,
    );
  });

  it("keeps the interval visible but disabled while auto refresh is off", () => {
    const html = renderToStaticMarkup(
      <QuickPanelRefreshSettingsRows
        shell={shell({ quickPanelAutoRefresh: false, quickPanelRefreshInterval: "60s" })}
        onSettingChange={() => {}}
      />,
    );
    expect(html).toMatch(
      /data-settings-option="quick-panel-refresh-interval:60s"[^>]*aria-pressed="true"/,
    );
    expect(html).toMatch(/data-settings-option="quick-panel-refresh-interval:15s"[^>]*disabled/);
  });

  it("writes the shell settings keys in the shell representation", () => {
    const writes: Array<[string, unknown]> = [];
    const element = QuickPanelRefreshSettingsRows({
      shell: shell(),
      onSettingChange: (key: string, value: unknown) => writes.push([key, value]),
    });
    expect(element).toBeTruthy();
    // The component must speak the shell vocabulary: a boolean switch and a
    // unit-suffixed interval, which is what the Rust normalize whitelist expects
    const source = fs.readFileSync(
      path.join(process.cwd(), "..", "src", "shared", "components", "settings", "QuickPanelRefreshSettings.tsx"),
      "utf8",
    );
    expect(source).toContain('"quickPanelAutoRefresh"');
    expect(source).toContain('"quickPanelRefreshInterval"');
    expect(source).toContain("${seconds}s");
    expect(source).not.toContain("/api/settings");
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
        "Auto refresh interval",
        "How often the panel refreshes",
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
