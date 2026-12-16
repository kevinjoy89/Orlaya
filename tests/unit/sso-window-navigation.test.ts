// The sign-in flow leaves the panel origin, so it must not run in the main
// window: the main window carries the shell guard token in its User-Agent, and
// the identity provider must never receive it.
//
// The desktop shell opens the flow in a dedicated window (see
// desktop-tauri/src-tauri/src/shell/window.rs), so the panel opens a window
// instead of navigating itself.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
const LOGIN_PAGE = join(REPO, "src/panel/pages/login/page.tsx");

describe("SSO sign-in window", () => {
  const src = readFileSync(LOGIN_PAGE, "utf8");

  it("opens the sign-in flow in a window instead of navigating the app window", () => {
    expect(src).toMatch(/window\.open\(/);
    expect(src).not.toMatch(/window\.location\.href\s*=\s*"\/api\/auth\/(oidc|saml)\/start"/);
    expect(src).not.toMatch(/window\.location\.assign\("\/api\/auth\/(oidc|saml)\/start"/);
  });

  it("waits for the session instead of assuming it", () => {
    // The session cookie is set by the callback in the other window, so the
    // login page has to look for it.
    expect(src).toMatch(/\/api\/auth\/status/);
    expect(src).toMatch(/authenticated/);
  });
});
