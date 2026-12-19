// Interaction guard for the menu bar and tray settings.
//
// The environment is node without jsdom, so this avoids DOM events: call the
// component once as a pure function, walk the element tree, and invoke the
// onClick/onChange props directly. That asserts which key a click writes and with
// what value, the seam a user actually observes, instead of an internal state.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import TraySettings from "@/shared/components/settings/TraySettings";

const REPO = path.join(process.cwd(), "..");
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), "utf8");

/**
 * Flatten a React element tree into host elements, calling function components.
 *
 * @param node The element or children value to walk
 * @param out Accumulator for host elements
 * @return Every host element in the tree
 */
function flatten(node: any, out: any[] = []): any[] {
  if (node === null || node === undefined || node === false || node === true) return out;
  if (Array.isArray(node)) {
    for (const child of node) flatten(child, out);
    return out;
  }
  if (typeof node !== "object") return out;
  if (typeof node.type === "function") return flatten(node.type(node.props), out);
  out.push(node);
  flatten(node.props?.children, out);
  return out;
}

/** Render TraySettings once and return the flattened host elements */
function render(props: any) {
  return flatten(React.createElement(TraySettings, props));
}

/** Find the segmented option button for a group/value pair */
function option(nodes: any[], group: string, value: string) {
  const found = nodes.find(
    (n) => n.props?.["data-settings-option"] === `${group}:${value}`,
  );
  expect(found, `缺少选项 ${group}:${value}`).toBeTruthy();
  return found;
}

/**
 * Return the whole opening tag that carries the given attribute fragment.
 *
 * SSR emits attributes in a fixed order per element type, but pinning that order
 * in a test makes it break whenever a prop moves. Slice the tag instead and
 * assert its attributes individually.
 *
 * @param html The rendered markup
 * @param needle An attribute fragment that occurs once in the markup
 * @return The opening tag containing the fragment
 */
function tagWith(html: string, needle: string): string {
  const at = html.indexOf(needle);
  expect(at, `找不到 ${needle}`).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
}

/** Find the switch button by its data name */
function toggle(nodes: any[], name: string) {
  const found = nodes.find((n) => n.props?.["data-settings-switch"] === name);
  expect(found, `缺少开关 ${name}`).toBeTruthy();
  return found;
}

describe("TraySettings 渲染", () => {
  it("默认载荷下渲染全部控件，并取壳层默认值", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, { shell: { platform: "macos" }, onSettingChange: () => {} }),
    );
    // All group headings and the key controls are present
    for (const text of [
      "Left-click action",
      "Menu bar metric",
      "Quick panel default page",
      "Remember last page",
      "Auto refresh",
    ]) {
      expect(html, text).toContain(text);
    }
    // Defaults: left click shows the panel, overview landing page, no page memory, auto refresh on, 30 s
    expect(
      tagWith(html, 'data-settings-option="tray-left-click:quickPanel"'),
    ).toContain('aria-pressed="true"');
    expect(
      tagWith(html, 'data-settings-option="quick-panel-default-page:overview"'),
    ).toContain('aria-pressed="true"');
    expect(
      tagWith(html, 'data-settings-switch="quickPanelRememberPage"'),
    ).toContain('aria-checked="false"');
    expect(
      tagWith(html, 'data-settings-switch="quickPanelAutoRefresh"'),
    ).toContain('aria-checked="true"');
    expect(
      tagWith(html, 'data-settings-option="quick-panel-refresh-interval:30s"'),
    ).toContain('aria-pressed="true"');
  });

  it("图标模式隐藏数据源和周期，显示指标时也只有一组共享间隔", () => {
    const off = renderToStaticMarkup(
      React.createElement(TraySettings, { shell: { platform: "macos" }, onSettingChange: () => {} }),
    );
    expect(off).not.toContain('data-settings-option="tray-source:gateway"');

    const on = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "macos", trayUsageEnabled: true },
        onSettingChange: () => {},
      }),
    );
    expect(on).toContain('data-settings-option="tray-source:gateway"');
    expect(on).toContain('data-settings-option="tray-period:day"');
    expect(on).not.toContain('data-settings-option="tray-interval:');
    expect(on).toContain('data-settings-option="quick-panel-refresh-interval:1min"');
  });

  it("非 macOS 平台隐藏菜单栏指标并保留面板刷新选项", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "windows", trayUsageEnabled: true },
        onSettingChange: () => {},
      }),
    );
    expect(html).not.toContain("Menu bar metric");
    expect(html).toContain("quick-panel-refresh-interval:15s");
  });

  it("没有壳层桥时整段不渲染（浏览器形态不留空壳）", () => {
    expect(
      renderToStaticMarkup(React.createElement(TraySettings, { shell: undefined })),
    ).toBe("");
    expect(
      renderToStaticMarkup(
        React.createElement(TraySettings, { shell: { platform: "macos" } }),
      ),
    ).toBe("");
  });

  it("本地会话采集关闭时保留已选数据源", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: {
          platform: "macos",
          trayUsageEnabled: true,
          trayUsageSource: "local",
          agentUsageEnabled: false,
        },
        onSettingChange: () => {},
      }),
    );
    expect(tagWith(html, 'data-settings-option="tray-source:local"')).toContain('aria-pressed="true"');
  });
});

describe("TraySettings 写回壳层设置", () => {
  it("左键行为写 trayLeftClickAction", () => {
    const onSettingChange = vi.fn();
    const nodes = render({ shell: { platform: "macos" }, onSettingChange });
    option(nodes, "tray-left-click", "mainWindow").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("trayLeftClickAction", "mainWindow");
    option(nodes, "tray-left-click", "quickPanel").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("trayLeftClickAction", "quickPanel");
  });

  it("菜单栏指标、数据源、周期各自写对应的键", () => {
    const onSettingChange = vi.fn();
    const nodes = render({
      shell: { platform: "macos", trayUsageEnabled: true },
      onSettingChange,
    });
    option(nodes, "tray-metric", "cost").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("trayMetric", "cost");
    option(nodes, "tray-source", "local").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("trayUsageSource", "local");
    option(nodes, "tray-period", "month").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("trayUsagePeriod", "month");
  });

  it("快捷面板偏好写 quickPanel* 三个键", () => {
    const onSettingChange = vi.fn();
    const nodes = render({ shell: { platform: "macos" }, onSettingChange });
    option(nodes, "quick-panel-default-page", "quota").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("quickPanelDefaultPage", "quota");
    toggle(nodes, "quickPanelRememberPage").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("quickPanelRememberPage", true);
    toggle(nodes, "quickPanelAutoRefresh").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("quickPanelAutoRefresh", false);
  });

  it("关闭面板自动刷新后仍可修改共享间隔，每次点击只写一个壳层键", () => {
    const onSettingChange = vi.fn();
    const nodes = render({
      shell: { platform: "macos", quickPanelAutoRefresh: false, trayMetric: "tokens" },
      onSettingChange,
    });
    for (const value of ["15s", "30s", "1min", "5min"]) {
      const button = option(nodes, "quick-panel-refresh-interval", value);
      expect(button.props.disabled).toBeFalsy();
      button.props.onClick();
      expect(onSettingChange.mock.calls).toEqual([["trayUsageInterval", value]]);
      onSettingChange.mockClear();
    }
  });
});

describe("旧配置升级", () => {
  it("只含旧键的载荷不会崩，新键全部落到默认值", () => {
    // The shell settings file before this section held only these ten keys; normalize fills the new ones
    const legacy = {
      closeAction: "dock",
      launchAtLogin: false,
      locale: "",
      theme: "system",
      trayUsageEnabled: true,
      trayUsagePeriod: "week",
      trayUsageInterval: "5min",
      trayUsageSource: "local",
      agentUsageEnabled: true,
      platform: "macos",
    };
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, { shell: legacy, onSettingChange: () => {} }),
    );
    // The old keys still apply
    expect(
      tagWith(html, 'data-settings-option="tray-period:week"'),
    ).toContain('aria-pressed="true"');
    expect(
      tagWith(html, 'data-settings-option="tray-source:local"'),
    ).toContain('aria-pressed="true"');
    // New keys take defaults: toggle, overview, no memory, auto refresh on, 30 s
    expect(
      tagWith(html, 'data-settings-option="tray-left-click:quickPanel"'),
    ).toContain('aria-pressed="true"');
    expect(
      tagWith(html, 'data-settings-option="quick-panel-default-page:overview"'),
    ).toContain('aria-pressed="true"');
    expect(
      tagWith(html, 'data-settings-switch="quickPanelRememberPage"'),
    ).toContain('aria-checked="false"');
    expect(
      tagWith(html, 'data-settings-switch="quickPanelAutoRefresh"'),
    ).toContain('aria-checked="true"');
    expect(
      tagWith(html, 'data-settings-option="quick-panel-refresh-interval:5min"'),
    ).toContain('aria-pressed="true"');
  });

  it("非法值回落默认，而不是渲染成没有选中项的分段控件", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: {
          platform: "macos",
          trayLeftClickAction: "bogus",
          quickPanelDefaultPage: "settings",
          trayUsageInterval: "5s",
        },
        onSettingChange: () => {},
      }),
    );
    expect(
      tagWith(html, 'data-settings-option="tray-left-click:quickPanel"'),
    ).toContain('aria-pressed="true"');
    expect(
      tagWith(html, 'data-settings-option="quick-panel-default-page:overview"'),
    ).toContain('aria-pressed="true"');
    expect(
      tagWith(html, 'data-settings-option="quick-panel-refresh-interval:30s"'),
    ).toContain('aria-pressed="true"');
  });
});

describe("后续工单的预留位置", () => {
  it("本段是托盘相关设置的唯一位置：UsageSettings 不再渲染托盘项", () => {
    const usage = read("src/shared/components/settings/UsageSettings.tsx");
    for (const stale of [
      "Tray Token Usage",
      "trayUsageEnabled",
      "tray-source",
      "tray-period",
      "tray-interval",
    ]) {
      expect(usage, `UsageSettings 仍有 ${stale}`).not.toContain(stale);
    }
    // The three gateway usage controls stay where they were
    expect(usage).toContain("Period scope");
    expect(usage).toContain("Display currency");
    expect(usage).toContain("Mask account details");
  });
});
