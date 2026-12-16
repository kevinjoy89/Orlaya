// Settings keys owned by removed features.
export const DEPRECATED_SETTINGS_KEYS = [
  "mitmEnabled",
  "mitmSudoEncrypted",
  "mitmRouterBaseUrl",
  "mitmCertInstalled",
  "dnsToolEnabled",
  "tunnelEnabled",
  "tunnelUrl",
  "tunnelProvider",
  "tailscaleEnabled",
  "tailscaleUrl",
  "tunnelDashboardAccess",
];

/**
 * Removes deprecated settings in place.
 *
 * @param settings Parsed settings object
 * @returns Whether any key was removed
 */
export function stripDeprecatedSettings(settings: Record<string, unknown>): boolean {
  let changed = false;
  for (const key of DEPRECATED_SETTINGS_KEYS) {
    if (Object.prototype.hasOwnProperty.call(settings, key)) {
      delete settings[key];
      changed = true;
    }
  }
  return changed;
}
