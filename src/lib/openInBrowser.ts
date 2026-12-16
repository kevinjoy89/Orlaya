/**
 * Launch an allowlisted URL in a specific local browser brand and profile
 *
 * Uses OS launch services (`/usr/bin/open` on macOS and `open` on desktop peers)
 * rather than spawning browser executables directly so LaunchServices handles
 * running instances without triggering macOS App Management prompts
 */

import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import open from "open";

const execFileAsync = promisify(execFile);

const MAC_OPEN_BIN = fs.existsSync("/usr/bin/open") ? "/usr/bin/open" : "open";
const CHROMIUM_PROFILE_DIR_RE = /^(Default|Profile \d+)$/;

interface BrowserTargetSpec {
  canonicalName: string;
  darwinBundleId?: string;
  darwinAppNames: string[];
  win32Apps: string[];
  linuxApps: string[];
  darwinUserDataRel?: string[];
  supportsProfileDir: boolean;
}

const BROWSER_TARGETS: Record<string, BrowserTargetSpec> = {
  chrome: {
    canonicalName: "Chrome",
    darwinBundleId: "com.google.Chrome",
    darwinAppNames: ["Google Chrome"],
    win32Apps: ["chrome"],
    linuxApps: ["google-chrome", "google-chrome-stable"],
    darwinUserDataRel: ["Google", "Chrome"],
    supportsProfileDir: true,
  },
  edge: {
    canonicalName: "Edge",
    darwinBundleId: "com.microsoft.edgemac",
    darwinAppNames: ["Microsoft Edge"],
    win32Apps: ["msedge"],
    linuxApps: ["microsoft-edge", "microsoft-edge-dev"],
    darwinUserDataRel: ["Microsoft Edge"],
    supportsProfileDir: true,
  },
  brave: {
    canonicalName: "Brave",
    darwinBundleId: "com.brave.Browser",
    darwinAppNames: ["Brave Browser"],
    win32Apps: ["brave"],
    linuxApps: ["brave-browser", "brave"],
    darwinUserDataRel: ["BraveSoftware", "Brave-Browser"],
    supportsProfileDir: true,
  },
  chromium: {
    canonicalName: "Chromium",
    darwinBundleId: "org.chromium.Chromium",
    darwinAppNames: ["Chromium"],
    win32Apps: ["chromium"],
    linuxApps: ["chromium", "chromium-browser"],
    darwinUserDataRel: ["Chromium"],
    supportsProfileDir: true,
  },
  arc: {
    canonicalName: "Arc",
    darwinBundleId: "company.thebrowser.Browser",
    darwinAppNames: ["Arc"],
    win32Apps: ["Arc"],
    linuxApps: [],
    supportsProfileDir: false,
  },
  vivaldi: {
    canonicalName: "Vivaldi",
    darwinBundleId: "com.vivaldi.Vivaldi",
    darwinAppNames: ["Vivaldi"],
    win32Apps: ["vivaldi"],
    linuxApps: ["vivaldi"],
    darwinUserDataRel: ["Vivaldi"],
    supportsProfileDir: true,
  },
  safari: {
    canonicalName: "Safari",
    darwinBundleId: "com.apple.Safari",
    darwinAppNames: ["Safari"],
    win32Apps: [],
    linuxApps: [],
    supportsProfileDir: false,
  },
  firefox: {
    canonicalName: "Firefox",
    darwinBundleId: "org.mozilla.firefox",
    darwinAppNames: ["Firefox"],
    win32Apps: ["firefox"],
    linuxApps: ["firefox"],
    supportsProfileDir: false,
  },
};

const BROWSER_ALIASES: Record<string, string> = {
  chrome: "chrome",
  "google chrome": "chrome",
  edge: "edge",
  "microsoft edge": "edge",
  brave: "brave",
  "brave browser": "brave",
  chromium: "chromium",
  arc: "arc",
  vivaldi: "vivaldi",
  safari: "safari",
  firefox: "firefox",
};

export interface OpenInBrowserInput {
  url: string;
  browser?: string | null;
  profile?: string | null;
}

export interface OpenInBrowserResult {
  opened: boolean;
  browser: string | null;
  profile: string | null;
  fallbackUsed: boolean;
}

export interface OpenInBrowserDeps {
  platform?: NodeJS.Platform;
  homeDir?: string;
  runCommand?: (bin: string, args: string[]) => Promise<unknown>;
  openWithPackage?: (target: string, options?: Parameters<typeof open>[1]) => Promise<unknown>;
  countProfiles?: (userDataDir: string) => number;
}

export function resolveBrowserTarget(browser: unknown): BrowserTargetSpec | null {
  if (typeof browser !== "string") return null;
  const key = BROWSER_ALIASES[browser.trim().toLowerCase()];
  return key ? BROWSER_TARGETS[key] : null;
}

export function normalizeChromiumProfile(profile: unknown): string | null {
  if (typeof profile !== "string") return null;
  const trimmed = profile.trim();
  return CHROMIUM_PROFILE_DIR_RE.test(trimmed) ? trimmed : null;
}

function defaultCountProfiles(userDataDir: string): number {
  try {
    if (!fs.existsSync(userDataDir)) return 0;
    return fs
      .readdirSync(userDataDir, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && CHROMIUM_PROFILE_DIR_RE.test(entry.name)).length;
  } catch {
    return 0;
  }
}

function assertHttpUrl(rawUrl: string): string {
  const parsed = new URL(rawUrl);
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error(`Unsupported URL protocol: ${parsed.protocol}`);
  }
  return parsed.toString();
}

/**
 * Open a validated HTTP/HTTPS URL in the recorded source browser (and Chromium profile when needed)
 *
 * @param input target URL alongside optional browser brand and profile directory name
 * @param deps injectable platform/runner hooks for deterministic unit testing
 * @return outcome describing the browser invoked and whether fallback occurred
 */
export async function openInTargetBrowser(
  input: OpenInBrowserInput,
  deps: OpenInBrowserDeps = {},
): Promise<OpenInBrowserResult> {
  const safeUrl = assertHttpUrl(input.url);
  const platform = deps.platform ?? process.platform;
  const homeDir = deps.homeDir ?? os.homedir();
  const runCommand =
    deps.runCommand ?? ((bin: string, args: string[]) => execFileAsync(bin, args, { timeout: 10000 }));
  const openWithPackage = deps.openWithPackage ?? open;
  const countProfiles = deps.countProfiles ?? defaultCountProfiles;

  const targetSpec = resolveBrowserTarget(input.browser);
  const safeProfile = normalizeChromiumProfile(input.profile);

  if (targetSpec && platform === "darwin") {
    const profileDir = targetSpec.supportsProfileDir ? safeProfile : null;
    const needsProfileArg = Boolean(
      profileDir &&
        (profileDir !== "Default" ||
          (targetSpec.darwinUserDataRel &&
            countProfiles(path.join(homeDir, "Library", "Application Support", ...targetSpec.darwinUserDataRel)) >
              1)),
    );

    const launchVariants: Array<{ args: string[]; usedProfile: string | null }> = [];
    if (needsProfileArg && profileDir) {
      if (targetSpec.darwinBundleId) {
        launchVariants.push({
          args: ["-b", targetSpec.darwinBundleId, "-n", "--args", `--profile-directory=${profileDir}`, safeUrl],
          usedProfile: profileDir,
        });
      }
      for (const appName of targetSpec.darwinAppNames) {
        launchVariants.push({
          args: ["-a", appName, "-n", "--args", `--profile-directory=${profileDir}`, safeUrl],
          usedProfile: profileDir,
        });
      }
    }
    if (targetSpec.darwinBundleId) {
      launchVariants.push({ args: ["-b", targetSpec.darwinBundleId, safeUrl], usedProfile: null });
    }
    for (const appName of targetSpec.darwinAppNames) {
      launchVariants.push({ args: ["-a", appName, safeUrl], usedProfile: null });
    }

    for (const variant of launchVariants) {
      try {
        await runCommand(MAC_OPEN_BIN, variant.args);
        return {
          opened: true,
          browser: targetSpec.canonicalName,
          profile: variant.usedProfile ?? (typeof input.profile === "string" && input.profile.trim() ? input.profile.trim() : null),
          fallbackUsed: false,
        };
      } catch {
        // Try next launch specifier or fallback to system default browser
      }
    }
  } else if (targetSpec) {
    const appNames = platform === "win32" ? targetSpec.win32Apps : targetSpec.linuxApps;
    const profileDir = targetSpec.supportsProfileDir ? safeProfile : null;
    const appArgs = profileDir ? [`--profile-directory=${profileDir}`] : [];
    for (const appName of appNames) {
      try {
        await openWithPackage(safeUrl, {
          app: appArgs.length > 0 ? { name: appName, arguments: appArgs } : { name: appName },
        });
        return {
          opened: true,
          browser: targetSpec.canonicalName,
          profile: profileDir,
          fallbackUsed: false,
        };
      } catch {
        // Continue trying candidate executables before falling back to system default
      }
    }
  }

  if (platform === "darwin") {
    await runCommand(MAC_OPEN_BIN, [safeUrl]);
  } else {
    await openWithPackage(safeUrl);
  }
  return {
    opened: true,
    browser: null,
    profile: null,
    fallbackUsed: Boolean(targetSpec),
  };
}
