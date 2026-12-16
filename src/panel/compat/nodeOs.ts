// Browser shim for the node "os" builtin. The client graph reaches
// engine/providers/shared.ts (X-Stainless spoof headers built at module
// scope); the legacy client build stubbed these the same way. Values
// are inert in the browser — the client never sends those headers.
export function platform() {
  return "browser";
}

export function arch() {
  return "unknown";
}

export function hostname() {
  return "localhost";
}

export function type() {
  return "Browser";
}

export function release() {
  return "0";
}

export const EOL = "\n";

export default {
  platform,
  arch,
  hostname,
  type,
  release,
  EOL,
};
