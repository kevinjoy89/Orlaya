// Notification settings section for the quick panel.
//
// The section has to do three things the issue asks for and one it forbids:
// default off, an honest "permission denied" hint, an explicit permission
// request, and no silent re-prompt. The controls are asserted through the
// props the component emits, so a renamed setting key fails the test.
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  TRAY_GROUPS,
  TRAY_RESERVED_GROUPS,
} from "@/shared/components/settings/TraySettings";
import {
  PERMISSION_DENIED_HINT_ID,
  QuickPanelNotifySettings,
  notificationPermissionHint,
} from "@/shared/components/settings/QuickPanelNotifySettings";

const REPO = path.join(process.cwd(), "..");
const read = (rel: string) => fs.readFileSync(path.join(REPO, rel), "utf8");

function render(props: Partial<React.ComponentProps<typeof QuickPanelNotifySettings>> = {}) {
  return renderToStaticMarkup(
    React.createElement(QuickPanelNotifySettings, {
      shell: {},
      onSettingChange: () => {},
      ...props,
    }),
  );
}

describe("notification settings section", () => {
  it("is the notifications group, no longer a reserved placeholder", () => {
    expect([...TRAY_GROUPS]).toContain("notifications");
    expect([...TRAY_RESERVED_GROUPS]).not.toContain("notifications");
    // Order stays: the notification switch comes after the quick panel
    // preferences and before the shortcut block
    expect([...TRAY_GROUPS]).toEqual([
      "leftClick",
      "metrics",
      "trayUsage",
      "quickPanel",
      "notifications",
      "shortcuts",
    ]);
  });

  it("renders the switch off by default and only turns on an explicit true", () => {
    const off = render();
    expect(off).toContain('data-settings-switch="quickPanelNotifications"');
    expect(off).toMatch(/aria-checked="false"/);

    const on = render({ shell: { quickPanelNotifications: true } });
    expect(on).toMatch(/aria-checked="true"/);
  });

  it("writes the switch through the shell setting key", () => {
    const source = read("src/shared/components/settings/QuickPanelNotifySettings.tsx");
    expect(source).toContain('"quickPanelNotifications"');
    // The prompt record is shell state: the panel must never write it
    expect(source).not.toContain('"quickPanelNotifyPermissionAsked"');
  });

  it("shows the denied hint only when the OS refused the permission", () => {
    const denied = render({ permission: "denied" });
    expect(denied).toContain("System notifications are blocked");
    expect(denied).toContain(`data-settings-hint="${PERMISSION_DENIED_HINT_ID}"`);

    const granted = render({ permission: "granted" });
    expect(granted).not.toContain("System notifications are blocked");

    // The hint must not appear before anything was ever asked
    const unknown = render({ permission: "unknown" });
    expect(unknown).not.toContain("System notifications are blocked");
  });

  it("explains what the switch does and what it will not do", () => {
    const html = render({ shell: { quickPanelNotifications: true }, permission: "granted" });
    expect(html).toContain("Only when something gets worse");
    // The scope promise: notifications follow the watched projects
    expect(html).toContain("watched");
  });

  it("translates the permission state into fixed copy", () => {
    expect(notificationPermissionHint("denied")).toContain("blocked");
    expect(notificationPermissionHint("granted")).toBeNull();
    expect(notificationPermissionHint("unknown")).toBeNull();
  });

  it("ships the localized copy in both translation dictionaries", () => {
    for (const locale of ["zh-CN", "zh-TW"]) {
      const dict = JSON.parse(
        fs.readFileSync(
          path.join(REPO, "public", "i18n", "literals", `${locale}.json`),
          "utf8",
        ),
      );
      for (const key of [
        "System notifications",
        "Only when something gets worse",
        "System notifications are blocked",
      ]) {
        expect(typeof dict[key], `${locale}: ${key}`).toBe("string");
        expect(dict[key], `${locale}: ${key}`).not.toBe(key);
        expect(/[\u4e00-\u9fff]/.test(dict[key]), `${locale}: ${key}`).toBe(true);
      }
    }
  });
});
