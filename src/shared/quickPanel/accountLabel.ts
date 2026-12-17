/**
 * Mask an account label so the quick panel never shows the full identity by default
 *
 * @param label Account name or email address
 * @return Masked label, or null when there is nothing to show
 */
export function maskAccountLabel(label: string | null | undefined): string | null {
  if (typeof label !== "string") return null;
  const trimmed = label.trim();
  if (!trimmed) return null;
  const at = trimmed.indexOf("@");
  if (at > 0) {
    const first = Array.from(trimmed.slice(0, at))[0] || "";
    return `${first}***${trimmed.slice(at)}`;
  }
  const first = Array.from(trimmed)[0] || "";
  return `${first}***`;
}
