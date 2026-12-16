import { jsonResponse } from "@/server/response";
import { getSettings, updateSettings } from "@/lib/localDb";
import { applyOutboundProxyEnv } from "@/lib/network/outboundProxy";
import { resetComboRotation } from "engine/services/combo.js";
import { invalidateKnownSecrets } from "@/lib/dlp/index.js";
import { isLoopbackHeadroomUrl } from "@/lib/headroom/detect.js";
import { applyTrustedProxySetting } from "@/lib/auth/localTrust";
import bcrypt from "bcryptjs";
import { PROTECTED_SETTING_KEYS } from "@/lib/db/protectedSettings.js";
import { isQuickPanelRefreshInterval } from "@/shared/quickPanel/refresh";


const SETTINGS_RESPONSE_HEADERS = {
  "Cache-Control": "no-store"
};

export async function GET() {
  try {
    const settings = await getSettings();
    const { password, oidcClientSecret, ...safeSettings } = settings;
    safeSettings.oidcConfigured = !!(safeSettings.oidcIssuerUrl && safeSettings.oidcClientId && oidcClientSecret);

    const enableRequestLogs = process.env.ENABLE_REQUEST_LOGS === "true";

    return jsonResponse({
      ...safeSettings, 
      enableRequestLogs,
      hasPassword: !!password
    }, { headers: SETTINGS_RESPONSE_HEADERS });
  } catch (error) {
    console.log("Error getting settings:", error);
    return jsonResponse({ error: error.message }, { status: 500 });
  }
}

export async function PATCH(request) {
  try {
    const body = await request.json();

    // Strip protected secrets before any internal handling sets them
    for (const key of PROTECTED_SETTING_KEYS) delete body[key];

    if (
      Object.prototype.hasOwnProperty.call(body, "usageCostCurrency") &&
      body.usageCostCurrency !== "USD" &&
      body.usageCostCurrency !== "CNY"
    ) {
      return jsonResponse({ error: "usageCostCurrency must be USD or CNY" }, { status: 400 });
    }

    if (
      Object.prototype.hasOwnProperty.call(body, "maskAccountInfo") &&
      typeof body.maskAccountInfo !== "boolean"
    ) {
      return jsonResponse({ error: "maskAccountInfo must be a boolean" }, { status: 400 });
    }

    if (
      Object.prototype.hasOwnProperty.call(body, "quickPanelAutoRefresh") &&
      typeof body.quickPanelAutoRefresh !== "boolean"
    ) {
      return jsonResponse({ error: "quickPanelAutoRefresh must be a boolean" }, { status: 400 });
    }

    if (
      Object.prototype.hasOwnProperty.call(body, "quickPanelRefreshInterval") &&
      !isQuickPanelRefreshInterval(body.quickPanelRefreshInterval)
    ) {
      return jsonResponse(
        { error: "quickPanelRefreshInterval must be one of 15, 30 or 60" },
        { status: 400 },
      );
    }

    // The headroom proxy is a service the gateway starts on this machine and
    // then fetches server-side (health probe, token optimizer). A stored
    // non-loopback address would turn those fetches into an intranet probe, so
    // the setting only accepts a loopback URL.
    if (Object.prototype.hasOwnProperty.call(body, "headroomUrl")) {
      const headroomUrl = String(body.headroomUrl ?? "").trim();
      if (headroomUrl && !isLoopbackHeadroomUrl(headroomUrl)) {
        return jsonResponse({ error: "headroomUrl must point at a loopback address" }, { status: 400 });
      }
    }

    // If updating password, hash it
    if (body.newPassword) {
      const settings = await getSettings();
      const currentHash = settings.password;

      // Verify current password if it exists
      if (currentHash) {
        if (!body.currentPassword) {
          return jsonResponse({ error: "Current password required" }, { status: 400 });
        }
        const isValid = await bcrypt.compare(body.currentPassword, currentHash);
        if (!isValid) {
          return jsonResponse({ error: "Invalid current password" }, { status: 401 });
        }
      } else {
        // First time setting password, no current password needed
        // Allow empty currentPassword or default "123456"
        if (body.currentPassword && body.currentPassword !== "123456") {
           return jsonResponse({ error: "Invalid current password" }, { status: 401 });
        }
      }

      const salt = await bcrypt.genSalt(10);
      body.password = await bcrypt.hash(body.newPassword, salt);
      delete body.newPassword;
      delete body.currentPassword;
    }

    if (Object.prototype.hasOwnProperty.call(body, "oidcClientSecret")) {
      if (!body.oidcClientSecret || !String(body.oidcClientSecret).trim()) {
        delete body.oidcClientSecret;
      }
    }

    const settings = await updateSettings(body);

    // The trusted reverse proxy switch decides what counts as a local client,
    // so it has to take effect without a restart.
    if (Object.prototype.hasOwnProperty.call(body, "trustedProxy")) {
      applyTrustedProxySetting(settings);
    }

    // Apply outbound proxy settings immediately (no restart required)
    if (
      Object.prototype.hasOwnProperty.call(body, "outboundProxyEnabled") ||
      Object.prototype.hasOwnProperty.call(body, "outboundProxyUrl") ||
      Object.prototype.hasOwnProperty.call(body, "outboundNoProxy")
    ) {
      applyOutboundProxyEnv(settings);
    }

    // Invalidate cached known-secret list when redaction settings change
    if (
      Object.prototype.hasOwnProperty.call(body, "dlpMode") ||
      Object.prototype.hasOwnProperty.call(body, "dlpKnownSecrets")
    ) {
      invalidateKnownSecrets();
    }

    // Invalidate combo rotation state when strategy settings change
    if (
      Object.prototype.hasOwnProperty.call(body, "comboStrategy") ||
      Object.prototype.hasOwnProperty.call(body, "comboStickyRoundRobinLimit") ||
      Object.prototype.hasOwnProperty.call(body, "comboStrategies")
    ) {
      resetComboRotation();
    }

    if (
      Object.prototype.hasOwnProperty.call(body, "claudeAutoPing") ||
      Object.prototype.hasOwnProperty.call(body, "codexAutoPing")
    ) {
      // Keep the scheduler absent when no account opted in; load its provider graph only on demand.
      import("@/server/quota/quotaAutoPing")
        .then(({ configureQuotaAutoPing }: any) => {
          configureQuotaAutoPing(settings);
        })
        .catch((error) => console.warn("[AutoPing] settings update failed:", error.message));
    }

    const { password, oidcClientSecret, ...safeSettings } = settings;
    safeSettings.oidcConfigured = !!(safeSettings.oidcIssuerUrl && safeSettings.oidcClientId && oidcClientSecret);
    return jsonResponse(safeSettings, { headers: SETTINGS_RESPONSE_HEADERS });
  } catch (error) {
    console.log("Error updating settings:", error);
    return jsonResponse({ error: error.message }, { status: 500 });
  }
}
