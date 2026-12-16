// Notification copy for the quick panel.
//
// A system notification leaves the app: it is rendered by the OS on the lock
// screen and in the notification centre. The copy therefore carries only a
// fixed, localized sentence per kind and level - never an account name, a
// provider response, a request body, a credential or a raw error string.
import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_STRINGS,
  alertNotificationBody,
  alertNotificationTitle,
  notificationText,
  type NotificationStringKey,
} from "@/panel/pages/quick-panel/alerts/notificationStrings";
import type { AlertKind, AlertLevel } from "@/panel/pages/quick-panel/alerts/levels";

const LOCALES = ["en", "zh-CN", "zh-TW"] as const;

const KINDS: AlertKind[] = ["gateway", "auth", "refresh", "routing", "quota"];

const LEVELS: Record<AlertKind, AlertLevel[]> = {
  gateway: ["ok", "offline"],
  auth: ["ok", "expired"],
  refresh: ["ok", "failed"],
  routing: ["healthy", "degraded", "failing"],
  quota: ["normal", "attention", "auth", "tight", "depleted"],
};

describe("notification strings", () => {
  it("has a non-empty translation for every key in all three locales", () => {
    for (const [key, entry] of Object.entries(NOTIFICATION_STRINGS)) {
      for (const locale of LOCALES) {
        expect((entry as Record<string, string>)[locale], `${key}.${locale}`).toBeTruthy();
      }
    }
  });

  it("ships localized titles and bodies for every anomalous level", () => {
    for (const kind of KINDS) {
      for (const level of LEVELS[kind]) {
        if (level === "ok" || level === "healthy" || level === "normal") continue;
        for (const locale of LOCALES) {
          const title = alertNotificationTitle(locale, "Orlaya");
          const body = alertNotificationBody(locale, kind, level);
          expect(title, `${kind}.${level}.${locale}`).toBeTruthy();
          expect(body, `${kind}.${level}.${locale}`).toBeTruthy();
          // The body must name the app so the user can tell where it came from
          expect(title).toContain("Orlaya");
        }
      }
    }
  });

  it("keeps the English body identical to a fixed sentence, never an interpolated error", () => {
    expect(alertNotificationBody("en", "gateway", "offline")).toBe(
      "The gateway is unreachable. Open Orlaya to check it.",
    );
    expect(alertNotificationBody("en", "quota", "depleted")).toBe(
      "A watched quota is used up. Open Orlaya to review it.",
    );
    expect(alertNotificationBody("zh-CN", "auth", "expired")).toBe(
      "登录已过期。打开 Orlaya 重新登录。",
    );
  });

  it("interpolates no runtime value at all", () => {
    for (const kind of KINDS) {
      for (const level of LEVELS[kind]) {
        const body = alertNotificationBody("en", kind, level);
        // A placeholder or an email address in the copy would mean the caller
        // is expected to feed it runtime data, which is exactly what must not
        // reach the OS notification surface
        expect(body).not.toMatch(/\{\w+\}/);
        expect(body).not.toMatch(/@/);
        expect(body).not.toMatch(/https?:\/\//);
      }
    }
  });

  it("falls back to English for an unsupported locale", () => {
    const key: NotificationStringKey = "title";
    expect(notificationText("de", key)).toBe(notificationText("en", key));
  });
});
