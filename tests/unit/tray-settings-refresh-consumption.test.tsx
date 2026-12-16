// The tray section must host exactly one set of refresh controls.
//
// T04 added the menu bar & tray section with its own auto refresh switch and
// interval row; this panel work owns the same two preferences. The section now
// embeds the shared QuickPanelRefreshSettingsRows block, so the user sees one
// switch and one interval row, and every write goes through the shell bridge
// with the shell representation of the value.
import { afterAll, beforeAll, describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import TraySettings from "@/shared/components/settings/TraySettings";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (rel: string) => readFileSync(join(REPO, rel), "utf8");

const shell = (overrides: Record<string, unknown> = {}) => ({
  platform: "macos",
  trayLeftClickAction: "quickPanel",
  trayUsageEnabled: true,
  trayUsageSource: "gateway",
  trayUsagePeriod: "day",
  trayUsageInterval: "1min",
  quickPanelDefaultPage: "overview",
  quickPanelRememberPage: false,
  quickPanelAutoRefresh: true,
  quickPanelRefreshInterval: "30s",
  agentUsageEnabled: true,
  ...overrides,
});

describe("tray section hosts one set of refresh controls", () => {
  it("renders the shared refresh rows instead of its own duplicate controls", () => {
    const source = read("src/shared/components/settings/TraySettings.tsx");
    expect(source).toContain("QuickPanelRefreshSettingsRows");
    // The duplicate switch and interval row are gone
    expect(source).not.toContain('name="quickPanelAutoRefresh"');
    expect(source).not.toContain("PANEL_INTERVAL_OPTIONS");
  });

  it("keeps the default page and remember-last-page controls", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, { shell: shell(), onSettingChange: () => {} }),
    );
    expect(html).toContain("Quick panel default page");
    expect(html).toContain("Remember last page");
    expect(html).toContain('data-settings-option="quick-panel-default-page:overview"');
    expect(html).toContain('data-settings-switch="quickPanelRememberPage"');
  });

  it("renders exactly one auto refresh switch and one interval group", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, { shell: shell(), onSettingChange: () => {} }),
    );
    expect((html.match(/data-settings-switch="quickPanelAutoRefresh"/g) || []).length).toBe(1);
    expect((html.match(/data-settings-option="quick-panel-refresh-interval:/g) || []).length).toBe(3);
  });

  it("keeps the section shell-only and the refresh rows in the quick panel group", () => {
    const source = read("src/shared/components/settings/TraySettings.tsx");
    const groupIndex = source.indexOf('"quickPanel"');
    const rowsIndex = source.indexOf("<QuickPanelRefreshSettingsRows");
    expect(rowsIndex).toBeGreaterThan(groupIndex);
  });
});

describe("saving a refresh preference notifies the panel window", () => {
  it("dispatches the shared settings event after a shell write", () => {
    const source = read("src/shared/components/settings/TraySettings.tsx");
    expect(source).toContain("QUICK_PANEL_REFRESH_SETTINGS_EVENT");
    expect(source).toContain("dispatchEvent");
    // The event name must match what the panel window listens for
    const hook = read("src/panel/pages/quick-panel/useQuickPanelRefresh.ts");
    expect(hook).toContain("QUICK_PANEL_REFRESH_SETTINGS_EVENT");
  });
});

describe("setSetting arguments and the save event", () => {
  // Node has no window; the component only touches it inside the save handler,
  // so a minimal event target stands in for the browser window here
  const fakeWindow = new EventTarget();
  beforeAll(() => {
    (globalThis as any).window = fakeWindow;
  });
  afterAll(() => {
    delete (globalThis as any).window;
  });

  /**
   * Walk the rendered element tree to find a control by its data attribute.
   *
   * Function components are expanded on the way down, because the refresh rows
   * are a separate component whose props only exist after it renders.
   */
  function findByData(node: any, attr: string, value: string): any {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
      for (const child of node) {
        const hit = findByData(child, attr, value);
        if (hit) return hit;
      }
      return null;
    }
    const props = node.props || {};
    if (props[attr] === value) return node;
    if (typeof node.type === "function") {
      return findByData(node.type(props), attr, value);
    }
    const children = props.children;
    return findByData(Array.isArray(children) ? children.flat(Infinity) : [children], attr, value);
  }

  const renderTree = (onSettingChange: (key: string, value: unknown) => void | Promise<void>) =>
    TraySettings({ shell: shell(), onSettingChange }) as any;

  it("writes the boolean switch and the unit-suffixed interval through setSetting", () => {
    const writes: Array<[string, unknown]> = [];
    const tree = renderTree((key, value) => writes.push([key, value]));

    const intervalButton = findByData(tree, "data-settings-option", "quick-panel-refresh-interval:60s");
    expect(intervalButton, "interval option").not.toBeNull();
    intervalButton.props.onClick();
    expect(writes).toEqual([["quickPanelRefreshInterval", "60s"]]);

    writes.length = 0;
    const switchButton = findByData(tree, "data-settings-switch", "quickPanelAutoRefresh");
    expect(switchButton, "auto refresh switch").not.toBeNull();
    switchButton.props.onClick();
    expect(writes).toEqual([["quickPanelAutoRefresh", false]]);
  });

  it("keeps the default page and remember page writes on the shell bridge", () => {
    const writes: Array<[string, unknown]> = [];
    const tree = renderTree((key, value) => writes.push([key, value]));

    findByData(tree, "data-settings-option", "quick-panel-default-page:quota").props.onClick();
    findByData(tree, "data-settings-switch", "quickPanelRememberPage").props.onClick();
    expect(writes).toEqual([
      ["quickPanelDefaultPage", "quota"],
      ["quickPanelRememberPage", true],
    ]);
  });

  it("dispatches the shared event after a quick panel preference is saved", async () => {
    const seen: string[] = [];
    const listener = () => seen.push("refresh-settings");
    fakeWindow.addEventListener("orlaya:quick-panel-refresh-settings-changed", listener);
    try {
      const tree = renderTree(async () => {});
      findByData(tree, "data-settings-option", "quick-panel-refresh-interval:15s").props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(seen).toEqual(["refresh-settings"]);
    } finally {
      fakeWindow.removeEventListener("orlaya:quick-panel-refresh-settings-changed", listener);
    }
  });

  it("does not dispatch for a tray-only preference", async () => {
    const seen: string[] = [];
    const listener = () => seen.push("refresh-settings");
    fakeWindow.addEventListener("orlaya:quick-panel-refresh-settings-changed", listener);
    try {
      const tree = renderTree(async () => {});
      findByData(tree, "data-settings-option", "tray-source:local").props.onClick();
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(seen).toEqual([]);
    } finally {
      fakeWindow.removeEventListener("orlaya:quick-panel-refresh-settings-changed", listener);
    }
  });
});
