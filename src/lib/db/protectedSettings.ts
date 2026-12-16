import { stripDeprecatedSettings } from "./helpers/deprecatedSettings.js";

// The dashboard password is written by its password-change flow. It must never
// be mass-assigned from a request body or imported configuration file.
//
// The rule exists because a configuration import does not need the dashboard
// password to be decrypted, so an import that could write `settings.password`
// would turn a dashboard session into the dashboard password - and with it the
// ability to export every stored provider credential.
export const PROTECTED_SETTING_KEYS = ["password"] as const;

/**
 * A settings object without the protected keys.
 *
 * @param settings The settings to filter
 */
export function stripProtectedSettings(settings: any): any {
  if (!settings || typeof settings !== "object") return settings;
  const out = { ...settings };
  stripDeprecatedSettings(out);
  for (const key of PROTECTED_SETTING_KEYS) delete out[key];
  return out;
}

/**
 * The protected values of a settings object.
 *
 * @param settings The settings to read from
 */
export function pickProtectedSettings(settings: any): Record<string, any> {
  const out: Record<string, any> = {};
  if (!settings || typeof settings !== "object") return out;
  for (const key of PROTECTED_SETTING_KEYS) {
    if (settings[key] !== undefined) out[key] = settings[key];
  }
  return out;
}

/**
 * Merge the local protected values into an imported settings object.
 *
 * The local values always win: an import restores configuration, not the
 * credentials of the machine it came from. A protected key that has no local
 * value is dropped rather than taken from the payload.
 *
 * @param imported The settings from the imported payload
 * @param local The protected values of this machine
 */
export function mergeProtectedSettings(imported: any, local: Record<string, any>): any {
  if (!imported || typeof imported !== "object") return imported;
  const out = { ...imported };
  stripDeprecatedSettings(out);
  for (const key of PROTECTED_SETTING_KEYS) {
    if (local && local[key] !== undefined) out[key] = local[key];
    else delete out[key];
  }
  return out;
}
