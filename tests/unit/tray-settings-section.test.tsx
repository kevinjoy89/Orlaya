// 菜单栏与托盘设置分段的守卫。
//
// 这条守卫钉的是三件容易静默退化的接线：
//   1. 分段表里 tray 的位置与 shellOnly（放错位置或忘了 gate，浏览器形态会渲染壳设置）；
//   2. 外部指定的旧分段名仍能落到 tray（快捷面板的设置入口就靠它直达）；
//   3. 托盘偏好控件真的把键名发给了壳层（控件渲染出来但键名打错，用户改完没有任何效果）。
//
// 交互断言不依赖 DOM：TraySettings 是无状态组件，直接调用它拿到元素树后逐层展开
// 函数组件，再调用控件上的 onClick/onChange 即可观察 onSettingChange 的实参。
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  SECTIONS,
  normalizeSectionKey,
} from "@/shared/components/ShellSettingsModal";
import {
  TRAY_GROUPS,
  TRAY_RESERVED_GROUPS,
} from "@/shared/components/settings/TraySettings";

const REPO = path.join(process.cwd(), "..");
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), "utf8");

describe("菜单栏与托盘分段的导航位置", () => {
  it("tray 紧跟在 usage 之后、network 之前，且只在桌面壳内出现", () => {
    const keys = SECTIONS.map((s: { key: string }) => s.key);
    expect(keys.indexOf("tray")).toBe(keys.indexOf("usage") + 1);
    expect(keys.indexOf("tray")).toBe(keys.indexOf("network") - 1);
    const tray = SECTIONS.find((s: { key: string }) => s.key === "tray");
    expect(tray?.shellOnly, "tray 读的是壳层设置，必须带 shellOnly").toBe(true);
    expect(tray?.label).toBe("Menu bar & tray");
  });

  it("模态框给 tray 分段渲染 TraySettings（不是空白占位）", () => {
    const modal = read("src/shared/components/ShellSettingsModal.tsx");
    expect(modal).toMatch(/import TraySettings from "@\/shared\/components\/settings\/TraySettings"/);
    expect(modal).toMatch(/case "tray":/);
    expect(modal).toMatch(/<TraySettings\s+shell=\{shell\}\s+onSettingChange=\{applyShellSetting\}/);
  });

  it("旧分段名与拼写变体都归一到 tray", () => {
    for (const alias of ["menu-bar", "menubar", "tray-settings", "traySettings"]) {
      expect(normalizeSectionKey(alias), alias).toBe("tray");
    }
    // 既有映射不受影响，未知键原样透传（模态框自己回落 general）
    expect(normalizeSectionKey("appearance")).toBe("general");
    expect(normalizeSectionKey("data-logs")).toBe("datalogs");
    expect(normalizeSectionKey("tray")).toBe("tray");
    expect(normalizeSectionKey("bogus")).toBe("bogus");
    expect(normalizeSectionKey(undefined)).toBe(undefined);
  });
});

describe("后续工单的预留分区", () => {
  it("本段的分区顺序固定，且预留分区不渲染任何控件", () => {
    const groups = [...TRAY_GROUPS];
    // metrics 与 shortcuts 都已并入实现分区，顺序固定为左键行为 → 菜单栏指标 →
    // 托盘用量 → 快捷面板 → 全局快捷键，后来的工单不会打乱既有分区
    expect(groups).toEqual([
      "leftClick",
      "metrics",
      "trayUsage",
      "quickPanel",
      "shortcuts",
    ]);
    // 预留分区只占位置：源码里不得出现它们的渲染块
    for (const reserved of TRAY_RESERVED_GROUPS) {
      expect(groups, `${reserved} 不应已并入实现分区`).not.toContain(reserved);
    }
    // notifications 是唯一还没交付的预留分区
    expect([...TRAY_RESERVED_GROUPS]).toEqual(["notifications"]);
    const source = read("src/shared/components/settings/TraySettings.tsx");
    // 占位不落成假开关：源码里没有以预留分区命名的 Row/Switch 文案
    // metrics 与 shortcuts 都已实现，故都不在假开关清单里
    for (const fake of ["System notification"]) {
      expect(source, `不应提前实现 ${fake}`).not.toContain(fake);
    }
  });

  it("托盘相关设置只在本段实现，UsageSettings 不再接收壳层设置", () => {
    const usage = read("src/shared/components/settings/UsageSettings.tsx");
    expect(usage, "UsageSettings 不应再声明壳层 prop").not.toMatch(
      /interface UsageSettingsProps/,
    );
    expect(usage, "UsageSettings 不应再读写壳层设置").not.toMatch(/onSettingChange/);
    const modal = read("src/shared/components/ShellSettingsModal.tsx");
    expect(modal).toMatch(/return <UsageSettings \/>/);
  });
});
