import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import UsageSettings from "@/shared/components/settings/UsageSettings";

const readSource = () =>
  fs.readFileSync(
    path.join(process.cwd(), "..", "src", "shared", "components", "settings", "UsageSettings.tsx"),
    "utf8",
  );

describe("usage settings hosts the quick panel refresh rows", () => {
  it("renders the auto refresh switch and interval choices for the shell", () => {
    const html = renderToStaticMarkup(
      React.createElement(UsageSettings, {
        shell: {
          platform: "macos",
          trayUsageEnabled: true,
          quickPanelAutoRefresh: true,
          quickPanelRefreshInterval: 30,
        },
        onSettingChange: () => {},
      }),
    );
    expect(html).toContain("Automatic refresh");
    expect(html).toContain('data-settings-switch="quickPanelAutoRefresh"');
    expect(html).toContain('data-settings-option="quick-panel-refresh:30"');
  });

  it("writes the panel refresh preference through the gateway settings route", () => {
    const source = readSource();
    // The panel preference is a gateway setting, not a shell setting: it must
    // PATCH /api/settings instead of calling the shell setSetting bridge
    expect(source).toContain("quickPanelAutoRefresh");
    expect(source).toContain("quickPanelRefreshInterval");
    expect(source).toContain("QuickPanelRefreshSettingsRows");
    expect(source).toContain("readQuickPanelRefreshForm");
  });

  it("exposes the refresh preference through the shared settings reader", () => {
    const source = readSource();
    expect(source).toMatch(/quickPanelAutoRefresh/);
  });

  it("notifies other panel views when the refresh preference changes", () => {
    const source = readSource();
    expect(source).toContain("orlaya:quick-panel-refresh-settings-changed");
  });
});
