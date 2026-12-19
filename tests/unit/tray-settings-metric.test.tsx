// Guard for the menu bar metric group.
//
// The acceptance points: main window settings offer icon only, total tokens,
// reference cost, request count and lowest remaining quota; platforms other than
// macOS hide what does not apply; settings link to watched quota management. All
// three live in the metrics group, so the assertions target the visible seams:
// which options render, which key a click writes, and which platform hides them.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import TraySettings, {
  TRAY_GROUPS,
  TRAY_METRIC_OPTIONS,
  TRAY_RESERVED_GROUPS,
} from "@/shared/components/settings/TraySettings";

const REPO = path.join(process.cwd(), "..");
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), "utf8");

/** Walk the element tree down to the host element */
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

function render(props: any) {
  return flatten(React.createElement(TraySettings, props));
}

function option(nodes: any[], group: string, value: string) {
  const found = nodes.find((n) => n.props?.["data-settings-option"] === `${group}:${value}`);
  expect(found, `缺少选项 ${group}:${value}`).toBeTruthy();
  return found;
}

function tagWith(html: string, needle: string): string {
  const at = html.indexOf(needle);
  expect(at, `找不到 ${needle}`).toBeGreaterThan(-1);
  return html.slice(html.lastIndexOf("<", at), html.indexOf(">", at) + 1);
}

describe("菜单栏指标分区", () => {
  it("五个选项齐全，且顺序与工单一致", () => {
    expect(TRAY_METRIC_OPTIONS.map((o) => o.value)).toEqual([
      "icon",
      "tokens",
      "cost",
      "requests",
      "lowestQuota",
    ]);
  });

  it("metrics 已并入实现分区，不再是预留占位", () => {
    expect([...TRAY_GROUPS]).toContain("metrics");
    expect([...TRAY_RESERVED_GROUPS]).not.toContain("metrics");
    // The order is fixed: left click, menu bar metric, tray usage, quick panel, and
    // later groups append (shortcuts already sits last), so this asserts the four
    // leading entries as a prefix rather than the whole table length
    expect([...TRAY_GROUPS].slice(0, 4)).toEqual([
      "leftClick",
      "metrics",
      "trayUsage",
      "quickPanel",
    ]);
    // A new group only appends at the end and never shifts ahead of the metric group
    expect([...TRAY_GROUPS].indexOf("metrics")).toBe(1);
  });

  it("macOS 渲染五个选项并选中当前指标", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "macos", trayMetric: "cost" },
        onSettingChange: () => {},
      }),
    );
    for (const value of ["icon", "tokens", "cost", "requests", "lowestQuota"]) {
      expect(html, value).toContain(`data-settings-option="tray-metric:${value}"`);
    }
    expect(tagWith(html, 'data-settings-option="tray-metric:cost"')).toContain('aria-pressed="true"');
    // The other options are not selected at the same time
    expect(tagWith(html, 'data-settings-option="tray-metric:tokens"')).toContain('aria-pressed="false"');
  });

  it("非 macOS 隐藏整段指标选项（不是禁用）", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "windows", trayMetric: "tokens" },
        onSettingChange: () => {},
      }),
    );
    expect(html).not.toContain("data-settings-option=\"tray-metric:icon\"");
    expect(html).not.toContain("Menu bar metric");
  });

  it("旧配置没有 trayMetric 时按仅图标渲染，不留下没有选中项的分段", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "macos", trayUsageEnabled: false },
        onSettingChange: () => {},
      }),
    );
    expect(tagWith(html, 'data-settings-option="tray-metric:icon"')).toContain('aria-pressed="true"');
  });

  it("旧配置 trayUsageEnabled=true 时回落 Token 指标（保持升级前的显示）", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "macos", trayUsageEnabled: true },
        onSettingChange: () => {},
      }),
    );
    expect(tagWith(html, 'data-settings-option="tray-metric:tokens"')).toContain('aria-pressed="true"');
  });

  it("非法指标值回落仅图标，而不是渲染成没有选中项", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "macos", trayMetric: "bogus" },
        onSettingChange: () => {},
      }),
    );
    expect(tagWith(html, 'data-settings-option="tray-metric:icon"')).toContain('aria-pressed="true"');
  });

  it("选择指标写 trayMetric", () => {
    const onSettingChange = vi.fn();
    const nodes = render({ shell: { platform: "macos", trayMetric: "tokens" }, onSettingChange });
    option(nodes, "tray-metric", "lowestQuota").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("trayMetric", "lowestQuota");
    option(nodes, "tray-metric", "icon").props.onClick();
    expect(onSettingChange).toHaveBeenCalledWith("trayMetric", "icon");
  });

  it("选择用量类指标后仍显示数据源、周期与独立刷新间隔", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "macos", trayMetric: "requests", trayUsageEnabled: true },
        onSettingChange: () => {},
      }),
    );
    expect(html).toContain('data-settings-option="tray-source:gateway"');
    expect(html).toContain('data-settings-option="tray-period:day"');
    expect(html).toContain('data-settings-option="quick-panel-refresh-interval:1min"');
  });
});

describe("关注额度管理入口", () => {
  it("metrics 分区里有一个「管理关注额度」入口", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "macos", trayMetric: "lowestQuota" },
        onSettingChange: () => {},
      }),
    );
    expect(html).toContain("Manage watched quotas");
  });

  it("点击入口跳到主窗口额度页并关掉设置弹窗", () => {
    const onManageQuota = vi.fn();
    const nodes = render({
      shell: { platform: "macos", trayMetric: "lowestQuota" },
      onSettingChange: () => {},
      onManageQuota,
    });
    const button = nodes.find((n) => n.props?.["data-settings-action"] === "manage-quota");
    expect(button, "缺少 data-settings-action=manage-quota 的入口").toBeTruthy();
    button.props.onClick();
    expect(onManageQuota).toHaveBeenCalledTimes(1);
  });

  it("没有回调时入口仍可渲染（宿主没接线也不会崩）", () => {
    const html = renderToStaticMarkup(
      React.createElement(TraySettings, {
        shell: { platform: "macos" },
        onSettingChange: () => {},
      }),
    );
    expect(html).toContain('data-settings-action="manage-quota"');
  });

  it("设置宿主把入口接到主窗口额度页路由", () => {
    const modal = read("src/shared/components/ShellSettingsModal.tsx");
    expect(modal).toMatch(/onManageQuota=/);
    expect(modal).toContain("/dashboard/quota-query");
  });
});
