// i18n coverage guard for provider REGISTRY display strings.
//
// providers-module-i18n.test.ts only scans JSX source, but the provider detail
// page also renders copy straight from engine registry display configs —
// notice banners (notice.text), risk/deprecation notices, per-kind notices and
// the ProviderInfoCard config rows. Those strings never appear in any .tsx
// literal, so a missing dictionary key silently renders English (this is how
// "Free tier: 27+ free models…" survived the first refill round). This gate
// diffs every rendered registry string against both dictionaries.
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect } from "vitest";
import REGISTRY from "../../engine/providers/registry/index.js";
import { MEDIA_PROVIDER_KINDS } from "../../src/shared/constants/providers.js";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOCALES = ["zh-CN", "zh-TW"] as const;

const dictionaries = Object.fromEntries(
  LOCALES.map((loc) => [
    loc,
    JSON.parse(readFileSync(join(REPO, "public/i18n/literals", `${loc}.json`), "utf8")),
  ]),
);

import { join } from "node:path";

// Same resolution the dashboard does: providersDisplay maps the RISK_NOTICE
// token to the full notice text before anything renders.
const providersDisplaySrc = readFileSync(
  join(REPO, "src/shared/constants/providersDisplay.ts"),
  "utf8",
);
const RISK_NOTICE = providersDisplaySrc.match(/export const RISK_NOTICE = "((?:[^"\\]|\\.)*)"/)?.[1] ?? "";

// Strings ProviderInfoCard renders beyond config values (labels are
// translate()d, plus the fixed values its formatters emit).
const PROVIDER_INFO_CARD_LABELS = [
  "Provider Info", "Notice", "Mode", "Model", "Endpoint", "Cost / call",
  "Pricing", "View pricing", "Free tier", "Free", "Free quota", "Unlimited",
  "Types", "Formats", "Max results", "Max chars",
];

function collectDisplayStrings(): Array<[string, string]> {
  const out = new Map<string, string>(); // string -> first provider id
  const add = (providerId: string, value: unknown) => {
    if (typeof value !== "string") return;
    const t = value.trim();
    // URLs, tokens and empty-ish strings are not prose; skip them.
    if (t.length < 2 || t === "RISK_NOTICE") return;
    if (/^https?:\/\//.test(t) || /^\//.test(t)) return;
    if (!/[A-Za-z]{2}/.test(t)) return;
    if (!out.has(t)) out.set(t, providerId);
  };

  for (const entry of REGISTRY) {
    const d = entry.display;
    if (!d) continue;
    const id = String(entry.id);
    if (d.deprecationNotice) add(id, d.deprecationNotice === "RISK_NOTICE" ? RISK_NOTICE : d.deprecationNotice);
    if (d.notice?.text) add(id, d.notice.text);
    if (d.kindNotice) for (const v of Object.values(d.kindNotice)) add(id, v);
    // ProviderInfoCard renders freeTier prose verbatim (non-mono translate()d)
    for (const cfgKey of ["searchConfig", "fetchConfig", "ttsConfig", "sttConfig", "embeddingConfig", "musicConfig", "systemoneConfig"]) {
      const cfg = (d as Record<string, any>)[cfgKey];
      if (cfg && typeof cfg === "object") add(id, (cfg as Record<string, unknown>).freeTier);
    }
  }

  for (const label of PROVIDER_INFO_CARD_LABELS) out.set(label, "ProviderInfoCard");
  // Media section headings: "<Label>" row title + "<Label> Config" info card title
  for (const kind of MEDIA_PROVIDER_KINDS) {
    out.set(kind.label, "MEDIA_PROVIDER_KINDS");
    out.set(`${kind.label} Config`, "MEDIA_PROVIDER_KINDS");
  }
  return [...out.entries()];
}

describe("供应商注册表 display 文案 i18n 覆盖", () => {
  const strings = collectDisplayStrings();

  it("抽到了注册表文案（防止提取逻辑静默失效）", () => {
    expect(strings.length).toBeGreaterThanOrEqual(20);
  });

  it("每个注册表可见字符串都是 zh-CN + zh-TW 词条", () => {
    const missing: string[] = [];
    for (const [s] of strings) {
      for (const loc of LOCALES) {
        if (!(s in dictionaries[loc])) missing.push(`${loc}: ${JSON.stringify(s)}`);
      }
    }
    expect(
      missing,
      `注册表文案未入典（缺了就静默显示英文）：\n${missing.join("\n")}`,
    ).toEqual([]);
  });
});
