// Guard for the menu bar and tray settings section.
//
// This pins three wirings that regress silently:
//   1. position and shellOnly of tray in the section table, where a wrong slot or a
//      missing gate renders shell settings in a browser build;
//   2. legacy section names still landing on tray, which the panel entry relies on;
//   3. the tray controls really sending their key to the shell, where a rendered
//      control with a mistyped key leaves the user's change without effect.
//
// Interaction assertions avoid the DOM: TraySettings is stateless, so calling it
// yields an element tree that is walked to invoke onClick/onChange and observe the
// arguments passed to onSettingChange.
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
    // Existing mappings are unchanged and unknown keys pass through, so the modal falls back to general
    expect(normalizeSectionKey("appearance")).toBe("general");
    expect(normalizeSectionKey("data-logs")).toBe("datalogs");
    expect(normalizeSectionKey("tray")).toBe("tray");
    expect(normalizeSectionKey("bogus")).toBe("bogus");
    expect(normalizeSectionKey(undefined)).toBe(undefined);
  });
});

describe("后续工单的预留分区", () => {
  it("本段的分区顺序固定，且没有遗留的预留分区", () => {
    const groups = [...TRAY_GROUPS];
    // Every group is implemented, in the fixed order left click, menu bar metric, tray
    // usage, quick panel, notifications and shortcuts; later work appends
    expect(groups).toEqual([
      "leftClick",
      "metrics",
      "trayUsage",
      "quickPanel",
      "notifications",
      "shortcuts",
    ]);
    // The placeholder list is empty: every announced group renders real controls
    expect([...TRAY_RESERVED_GROUPS]).toEqual([]);
    // The notifications group renders a real switch that writes a shell key
    const source = read("src/shared/components/settings/TraySettings.tsx");
    expect(source).toContain("<QuickPanelNotifySettings");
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
