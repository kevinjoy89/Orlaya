// Account label masking shared by the routing observation feed.
//
// The quick panel must never receive an unmasked account identifier, so both
// the persisted recent-request rows and the in-memory attempt traces mask
// through this single helper.

/**
 * Mask an account label before it leaves the gateway.
 *
 * Email addresses keep only the first local-part character and the domain;
 * display names keep only their first character; the opaque fallback that the
 * pending map already builds for unknown connections stays untouched.
 *
 * @param value Raw account label or connection id
 * @return The masked label, never empty
 */
export function maskAccountLabel(value: string | null | undefined): string {
  const raw = (value ?? "").trim();
  if (!raw) return "Account";
  if (/^Account\s+[0-9a-f]{8}(?:\.\.\.)?$/i.test(raw)) return raw;
  const at = raw.indexOf("@");
  if (at > 0) return `${raw[0]}***@${raw.slice(at + 1)}`;
  return `${raw[0]}***`;
}
