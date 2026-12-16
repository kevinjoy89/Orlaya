import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import UsageSettings, { readUsagePreferences } from "@/shared/components/settings/UsageSettings";

describe("account masking preference entry", () => {
  it("defaults to masked and only turns masking off on an explicit false", () => {
    expect(readUsagePreferences({})).toMatchObject({ maskAccountInfo: true });
    expect(readUsagePreferences({ maskAccountInfo: "no" }).maskAccountInfo).toBe(true);
    expect(readUsagePreferences({ maskAccountInfo: false }).maskAccountInfo).toBe(false);
    expect(readUsagePreferences({ maskAccountInfo: true }).maskAccountInfo).toBe(true);
  });

  it("renders the masking switch in the existing usage settings section", () => {
    const html = renderToStaticMarkup(
      React.createElement(UsageSettings, { shell: {}, onSettingChange: () => {} }),
    );
    expect(html).toContain("Mask account details");
    expect(html).toContain("Hide account names and email addresses in the quick panel");
    expect(html).toContain('data-settings-switch="maskAccountInfo"');
    expect(html).toMatch(/data-settings-switch="maskAccountInfo"[^>]*aria-checked="true"|aria-checked="true"[^>]*data-settings-switch="maskAccountInfo"/);
  });

  it("ships the localized settings copy in both translation dictionaries", () => {
    for (const locale of ["zh-CN", "zh-TW"]) {
      const dict = JSON.parse(
        fs.readFileSync(path.join(process.cwd(), "..", "public", "i18n", "literals", `${locale}.json`), "utf8"),
      );
      for (const key of [
        "Mask account details",
        "Hide account names and email addresses in the quick panel",
      ]) {
        expect(typeof dict[key], `${locale}: ${key}`).toBe("string");
        expect(dict[key], `${locale}: ${key}`).not.toBe(key);
        expect(/[\u4e00-\u9fff]/.test(dict[key]), `${locale}: ${key}`).toBe(true);
      }
    }
  });
});
