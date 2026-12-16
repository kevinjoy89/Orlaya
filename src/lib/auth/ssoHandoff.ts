// A sign-in that finished in another window.
//
// The desktop app runs the identity provider flow in its own window: that
// window's User-Agent carries no guard token, so the identity provider never
// receives it. The session cookie the callback sets only reaches the main
// window when both webviews share their cookie store - which is the case on
// the desktop platforms, but not something the flow should depend on.
//
// So the finished identity is parked here as well: the main window claims it
// with its own identity (the guard token, which only the desktop app carries)
// and receives a fresh session cookie in that response.

const HANDOFF_TTL_MS = 5 * 60 * 1000;

interface PendingSession {
  claims: Record<string, any>;
  expiresAt: number;
}

let pending: PendingSession | null = null;

/**
 * Park the identity of a sign-in that finished in another window.
 *
 * @param claims The session claims the callback minted
 */
export function parkSsoSession(claims: Record<string, any>): void {
  pending = {
    claims: { ...(claims || {}) },
    expiresAt: Date.now() + HANDOFF_TTL_MS,
  };
}

/**
 * Take the parked identity, if there is one and it has not expired.
 *
 * The parked identity is consumed: it can be claimed exactly once.
 */
export function claimSsoSession(): Record<string, any> | null {
  if (!pending) return null;
  if (pending.expiresAt <= Date.now()) {
    pending = null;
    return null;
  }
  const claims = pending.claims;
  pending = null;
  return claims;
}

/** Forget the parked identity. */
export function clearSsoSession(): void {
  pending = null;
}
