// 菜单栏与托盘设置的交互守卫。
//
// 环境是 node（仓库没有 jsdom），所以这里不用 DOM 事件，而是把组件当纯函数
// 调用一次拿到元素树，逐层展开函数组件后直接调用控件上的 onClick/onChange。
// 这样断言的是「点这个选项会写哪个键、写什么值」——正是用户可见行为的接缝，
// 而不是某个内部 state。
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
    // 三个分组标题与关键控件都在
    for (const text of [
      "Left-click action",
      "Tray Token Usage",
      "Quick panel default page",
      "Remember last page",
      "Auto refresh",
    ]) {
      expect(html, text).toContain(text);
    }
    // 默认值：单击切换面板、默认页面概览、不记住页面、自动刷新开、间隔 30s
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

  it("托盘用量关闭时不展开数据源/周期/间隔，开启后才出现", () => {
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
    expect(on).toContain('data-settings-option="tray-interval:1min"');
  });

  it("非 macOS 平台禁用托盘用量开关并给出常显提示", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "windows", trayUsageEnabled: true },
        onSettingChange: () => {},
      }),
    );
    expect(tagWith(html, 'data-settings-switch="trayUsageEnabled"')).toContain("disabled");
    expect(html).toContain("Tray usage display is available on macOS only");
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

  it("本地会话采集关闭时提示托盘数字为 0", () => {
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
    expect(html).toContain("Local session collection is off, so the tray number reads 0");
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

  it("托盘开关、数据源、周期、间隔各自写对应的键", () => {
    const onSettingChange = vi.fn();
    const nodes = render({
      shell: { platform: "macos", trayUsageEnabled: true },
      onSettingChange,
    });
    toggle(nodes, "trayUsageEnabled").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("trayUsageEnabled", false);
    option(nodes, "tray-source", "local").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("trayUsageSource", "local");
    option(nodes, "tray-period", "month").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("trayUsagePeriod", "month");
    option(nodes, "tray-interval", "5min").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("trayUsageInterval", "5min");
  });

  it("快捷面板偏好写 quickPanel* 四个键", () => {
    const onSettingChange = vi.fn();
    const nodes = render({ shell: { platform: "macos" }, onSettingChange });
    option(nodes, "quick-panel-default-page", "quota").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("quickPanelDefaultPage", "quota");
    toggle(nodes, "quickPanelRememberPage").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("quickPanelRememberPage", true);
    toggle(nodes, "quickPanelAutoRefresh").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("quickPanelAutoRefresh", false);
    option(nodes, "quick-panel-refresh-interval", "60s").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("quickPanelRefreshInterval", "60s");
  });

  it("关闭自动刷新后间隔控件禁用（不留下改了也不生效的选项）", () => {
    const nodes = render({
      shell: { platform: "macos", quickPanelAutoRefresh: false },
      onSettingChange: () => {},
    });
    expect(option(nodes, "quick-panel-refresh-interval", "15s").props.disabled).toBe(true);
  });
});

describe("旧配置升级", () => {
  it("只含旧键的载荷不会崩，新键全部落到默认值", () => {
    // 第一段之前的壳层设置文件只有这十个键（新增键由 Rust normalize 补默认）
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
    // 旧键仍然生效
    expect(
      tagWith(html, 'data-settings-option="tray-period:week"'),
    ).toContain('aria-pressed="true"');
    expect(
      tagWith(html, 'data-settings-option="tray-source:local"'),
    ).toContain('aria-pressed="true"');
    // 新键取默认：单击切换面板、概览、不记住、自动刷新开、30s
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

  it("非法值回落默认，而不是渲染成没有选中项的分段控件", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: {
          platform: "macos",
          trayLeftClickAction: "bogus",
          quickPanelDefaultPage: "settings",
          quickPanelRefreshInterval: "5s",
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
    // 与网关用量相关的三件留在原处
    expect(usage).toContain("Period scope");
    expect(usage).toContain("Display currency");
    expect(usage).toContain("Mask account details");
  });
});
