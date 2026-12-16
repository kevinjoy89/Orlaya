/**
 * Reads dashboard session cookies out of local browser cookie stores
 *
 * Some providers keep their dashboard session inside an HttpOnly cookie that is
 * unreachable from localStorage. On macOS this reads Chromium-family SQLite
 * cookie databases (including active WAL journals so freshly signed-in sessions
 * are visible immediately) as well as Safari's Cookies.binarycookies store.
 *
 * App-Bound encryption (the v20 prefix) uses a separate key hierarchy that this
 * reader does not attempt; callers report the condition and fall back to a
 * pasted session value.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

export interface BrowserCookieHit {
  browser: string;
  value: string;
}

export interface BrowserCookieCandidate {
  browser: string;
  profile: string;
  host: string;
  value: string;
  expiry: number | null;
  lastAccessMs: number;
}

export interface BrowserCookieScanResult {
  cookies: BrowserCookieCandidate[];
  scannedStores: number;
  warning?: string;
  message?: string;
  hasAppBound?: boolean;
  hasKeychainDenied?: boolean;
  allExpired?: boolean;
}

export interface BrowserCookieScanOptions {
  now?: number;
  brands?: Array<{
    name: string;
    userDataDir: string;
    safeStorageService: string;
  }>;
  safariFiles?: string[];
  resolveKey?: (service: string) => Buffer | null;
}

interface ChromiumBrand {
  name: string;
  root: string[];
  safeStorageService: string;
}

interface CookieRow {
  host: string;
  plainValue: string;
  encrypted: Uint8Array;
  expiry: number | null;
  lastAccessMs: number;
}

// Keychain service names published by each Chromium build on macOS
const CHROMIUM_BRANDS: ChromiumBrand[] = [
  { name: "Chrome", root: ["Google", "Chrome"], safeStorageService: "Chrome Safe Storage" },
  { name: "Edge", root: ["Microsoft Edge"], safeStorageService: "Microsoft Edge Safe Storage" },
  { name: "Brave", root: ["BraveSoftware", "Brave-Browser"], safeStorageService: "Brave Safe Storage" },
  { name: "Chromium", root: ["Chromium"], safeStorageService: "Chromium Safe Storage" },
  { name: "Arc", root: ["Arc", "User Data"], safeStorageService: "Arc Safe Storage" },
  { name: "Vivaldi", root: ["Vivaldi"], safeStorageService: "Vivaldi Safe Storage" },
];

// Cache only non-null keys so a transient Keychain prompt timeout can be retried
const KEY_CACHE = new Map<string, Buffer>();

// Resolve the security CLI by absolute path: the gateway sidecar inherits a
// trimmed PATH and must not depend on the caller's shell environment
const SECURITY_BIN = fs.existsSync("/usr/bin/security") ? "/usr/bin/security" : "security";

const CHROMIUM_EPOCH_OFFSET_SEC = 11644473600;
const SAFARI_EPOCH_OFFSET_SEC = 978307200;
const SAFARI_COOKIE_MAGIC = 0x636f6f6b; // "cook"
const MAX_SAFARI_FILE_BYTES = 32 * 1024 * 1024;
const MAX_SAFARI_PAGES = 4096;
const SAFARI_PERMISSION_MESSAGE =
  "macOS denied access to Safari website data. To import from Safari, allow Orlaya in System Settings → Privacy & Security → Full Disk Access, then quit and reopen Orlaya.";

/**
 * Derive the AES key from the browser's Keychain entry
 *
 * Only invoked once a matching encrypted cookie row is confirmed to exist in a
 * profile database, avoiding unnecessary system prompts for unused browsers
 *
 * @param service Keychain generic-password service name
 * @return 16-byte AES key, or null when unavailable or denied
 */
function safeStorageKey(service: string): Buffer | null {
  const cached = KEY_CACHE.get(service);
  if (cached) return cached;
  try {
    const password = execFileSync(SECURITY_BIN, ["find-generic-password", "-s", service, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      // Allow enough time for the user to review and approve a first-time Keychain prompt
      timeout: 25000,
    }).trim();
    if (password) {
      const key = crypto.pbkdf2Sync(password, "saltysalt", 1003, 16, "sha1");
      KEY_CACHE.set(service, key);
      return key;
    }
  } catch (error) {
    console.warn(
      "[browserCookies] keychain lookup failed for",
      service,
      "-",
      String((error as any)?.message || error).slice(0, 140),
    );
  }
  return null;
}

/**
 * Check whether a cookie host_key strictly belongs to the target domain suffix
 *
 * @param host Raw cookie domain (may carry a leading dot)
 * @param hostSuffix Target root domain (e.g. "u1s1app.com")
 * @return True when the host matches the domain or a subdomain
 */
export function isMatchingCookieHost(host: string, hostSuffix: string): boolean {
  const cleanHost = String(host || "").trim().toLowerCase().replace(/^\./, "");
  const cleanSuffix = String(hostSuffix || "").trim().toLowerCase().replace(/^\./, "");
  if (!cleanHost || !cleanSuffix) return false;
  return cleanHost === cleanSuffix || cleanHost.endsWith(`.${cleanSuffix}`);
}

/**
 * List candidate cookie databases and profile labels for one browser root
 *
 * @param userDataRoot Absolute user-data directory of the browser
 * @return Existing cookie database paths paired with profile labels
 */
function profileCookieDatabases(userDataRoot: string): Array<{ profile: string; dbPath: string }> {
  const found: Array<{ profile: string; dbPath: string }> = [];
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(userDataRoot, { withFileTypes: true });
  } catch {
    return found;
  }

  const profiles = entries
    .filter((entry) => entry.isDirectory() && /^(Default|Profile \d+)$/.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => {
      if (a === "Default") return -1;
      if (b === "Default") return 1;
      const numA = Number.parseInt(a.replace("Profile ", ""), 10) || 0;
      const numB = Number.parseInt(b.replace("Profile ", ""), 10) || 0;
      return numA - numB;
    });

  for (const profile of profiles) {
    // Current Chromium keeps Cookies under Network/, older builds put it directly under the profile
    for (const relative of ["Network/Cookies", "Cookies"]) {
      const candidate = path.join(userDataRoot, profile, relative);
      if (fs.existsSync(candidate)) {
        found.push({ profile, dbPath: candidate });
        break;
      }
    }
  }
  return found;
}

/**
 * Decrypt one Chromium cookie value
 *
 * @param encrypted Raw encrypted_value blob
 * @param host Cookie host key, used to strip the plaintext host hash
 * @param key AES key derived from the browser Keychain entry
 * @return Decrypted value, or null when the prefix is unsupported or the key mismatches
 */
export function decryptChromiumCookie(
  encrypted: Uint8Array,
  host: string,
  key: Buffer,
): string | null {
  const blob = Buffer.from(encrypted);
  if (blob.length < 4) return null;
  const prefix = blob.subarray(0, 3).toString("utf8");
  if (prefix !== "v10" && prefix !== "v11") return null;
  try {
    const iv = Buffer.alloc(16, 0x20);
    const decipher = crypto.createDecipheriv("aes-128-cbc", key, iv);
    let plain = Buffer.concat([decipher.update(blob.subarray(3)), decipher.final()]);
    if (plain.length > 32) {
      const expected = crypto.createHash("sha256").update(host).digest();
      if (plain.subarray(0, 32).equals(expected)) plain = plain.subarray(32);
    }
    return plain.toString("utf8").trim() || null;
  } catch {
    return null;
  }
}

function isAppBoundBlob(encrypted: Uint8Array): boolean {
  const blob = Buffer.from(encrypted);
  return blob.length >= 3 && blob.subarray(0, 3).toString("utf8") === "v20";
}

function decodeChromiumTimestampMs(webkitUs: unknown): number {
  if (typeof webkitUs === "bigint") {
    if (webkitUs <= 0n) return 0;
    const ms = webkitUs / 1000n - BigInt(CHROMIUM_EPOCH_OFFSET_SEC) * 1000n;
    return ms > 0n ? Number(ms) : 0;
  }
  const n = Number(webkitUs);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.max(0, Math.floor(n / 1000 - CHROMIUM_EPOCH_OFFSET_SEC * 1000));
}

function decodeChromiumExpirySec(webkitUs: unknown): number | null {
  if (typeof webkitUs === "bigint") {
    if (webkitUs <= 0n) return null;
    return Number(webkitUs / 1_000_000n) - CHROMIUM_EPOCH_OFFSET_SEC;
  }
  const n = Number(webkitUs);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.floor(n / 1_000_000 - CHROMIUM_EPOCH_OFFSET_SEC);
}

/**
 * Decode an optional JWT `exp` claim from a cookie value without throwing
 *
 * @param value Cookie string
 * @return Expiration epoch seconds or null
 */
function jwtExpirySec(value: string): number | null {
  try {
    const parts = value.split(".");
    if (parts.length !== 3 || !parts[1]) return null;
    const base64 = parts[1].replace(/-/g, "+").replace(/_/g, "/");
    const parsed = JSON.parse(Buffer.from(base64, "base64").toString("utf8"));
    return typeof parsed?.exp === "number" && Number.isFinite(parsed.exp) ? parsed.exp : null;
  } catch {
    return null;
  }
}

function resolveEffectiveExpiry(cookieExpiry: number | null, value: string): number | null {
  const tokenExp = jwtExpirySec(value);
  if (cookieExpiry !== null && tokenExp !== null) return Math.min(cookieExpiry, tokenExp);
  return cookieExpiry ?? tokenExp;
}

function copySnapshotWithWal(dbPath: string, snapshot: string): boolean {
  fs.copyFileSync(dbPath, snapshot);
  fs.chmodSync(snapshot, 0o600);
  let hasWal = false;
  for (const suffix of ["-wal", "-shm"]) {
    const sidecar = `${dbPath}${suffix}`;
    if (fs.existsSync(sidecar)) {
      fs.copyFileSync(sidecar, `${snapshot}${suffix}`);
      fs.chmodSync(`${snapshot}${suffix}`, 0o600);
      if (suffix === "-wal") hasWal = true;
    }
  }
  return hasWal;
}

function removeSnapshotFiles(snapshot: string): void {
  for (const target of [snapshot, `${snapshot}-wal`, `${snapshot}-shm`]) {
    try {
      fs.unlinkSync(target);
    } catch {
      // Snapshot file already absent
    }
  }
}

/**
 * Query one Chromium cookie database (including its WAL sidecar) for matching cookie rows
 *
 * @param dbPath Cookie database path
 * @param name Cookie name
 * @param hostSuffix Host suffix the cookie must match
 * @return Matching rows ordered by most recent access, or null if the DB could not be opened
 */
function readCookieRows(
  dbPath: string,
  name: string,
  hostSuffix: string,
): CookieRow[] | null {
  const rows: CookieRow[] = [];
  const snapshot = path.join(os.tmpdir(), `orlaya-cookie-${crypto.randomUUID()}.db`);
  try {
    const hasWal = copySnapshotWithWal(dbPath, snapshot);
    // Open read-write when a WAL journal exists so SQLite replays uncheckpointed logins
    const db = hasWal
      ? new DatabaseSync(snapshot)
      : new DatabaseSync(snapshot, { readOnly: true });
    try {
      const statement = db.prepare(
        "SELECT host_key, value, encrypted_value, expires_utc, last_access_utc, creation_utc " +
          "FROM cookies WHERE name = ? AND host_key LIKE ? " +
          "ORDER BY last_access_utc DESC, creation_utc DESC",
      );
      // WebKit microsecond timestamps exceed Number.MAX_SAFE_INTEGER, so read integers as BigInt
      statement.setReadBigInts(true);
      for (const row of statement.all(name, `%${hostSuffix}`) as any[]) {
        const host = String(row.host_key || "");
        if (!isMatchingCookieHost(host, hostSuffix)) continue;
        const encrypted = row.encrypted_value
          ? new Uint8Array(row.encrypted_value)
          : new Uint8Array(0);
        const lastAccessMs =
          decodeChromiumTimestampMs(row.last_access_utc) ||
          decodeChromiumTimestampMs(row.creation_utc);
        rows.push({
          host,
          plainValue: typeof row.value === "string" ? row.value.trim() : "",
          encrypted,
          expiry: decodeChromiumExpirySec(row.expires_utc),
          lastAccessMs,
        });
      }
      return rows;
    } finally {
      db.close();
    }
  } catch (error) {
    console.warn(
      "[browserCookies] cookie read failed for",
      dbPath,
      "-",
      String((error as any)?.message || error).slice(0, 140),
    );
    return null;
  } finally {
    removeSnapshotFiles(snapshot);
  }
}

function readCString(buf: Buffer, offset: number, limit: number): string {
  if (offset < 0 || offset >= limit) return "";
  const nul = buf.indexOf(0x00, offset);
  const end = nul >= 0 && nul < limit ? nul : limit;
  return buf.subarray(offset, end).toString("utf8").trim();
}

/**
 * Parse Safari's Cookies.binarycookies format for matching cookies
 *
 * @param buf Raw binarycookies buffer
 * @param targetName Cookie name to extract
 * @param hostSuffix Host suffix to enforce
 * @return Matching unencrypted Safari cookie rows
 */
export function parseSafariBinaryCookies(
  buf: Buffer,
  targetName: string,
  hostSuffix: string,
): BrowserCookieCandidate[] {
  if (buf.length < 8 || buf.readUInt32BE(0) !== SAFARI_COOKIE_MAGIC) return [];
  const numPages = buf.readUInt32BE(4);
  if (numPages === 0 || numPages > MAX_SAFARI_PAGES) return [];

  const headerEnd = 8 + numPages * 4;
  if (headerEnd > buf.length) return [];

  const pageSizes: number[] = [];
  for (let i = 0; i < numPages; i++) {
    pageSizes.push(buf.readUInt32BE(8 + i * 4));
  }

  const out: BrowserCookieCandidate[] = [];
  let pageStart = headerEnd;
  for (const pageSize of pageSizes) {
    const pageEnd = pageStart + pageSize;
    if (pageSize < 12 || pageEnd > buf.length) break;

    const numCookies = buf.readUInt32LE(pageStart + 4);
    const offsetsEnd = pageStart + 8 + numCookies * 4;
    if (offsetsEnd <= pageEnd) {
      for (let i = 0; i < numCookies; i++) {
        const relOffset = buf.readUInt32LE(pageStart + 8 + i * 4);
        const recStart = pageStart + relOffset;
        if (recStart + 56 > pageEnd) continue;

        const recSize = buf.readUInt32LE(recStart);
        const recEnd = Math.min(pageEnd, recStart + recSize);
        if (recSize < 56 || recStart + 56 > recEnd) continue;

        const domain = readCString(buf, recStart + buf.readUInt32LE(recStart + 16), recEnd);
        const name = readCString(buf, recStart + buf.readUInt32LE(recStart + 20), recEnd);
        if (name !== targetName || !isMatchingCookieHost(domain, hostSuffix)) continue;

        const value = readCString(buf, recStart + buf.readUInt32LE(recStart + 28), recEnd);
        if (!value) continue;

        const rawExp = buf.readDoubleLE(recStart + 40);
        const rawCreated = buf.readDoubleLE(recStart + 48);
        const cookieExp = Number.isFinite(rawExp) && rawExp > 0
          ? Math.floor(rawExp + SAFARI_EPOCH_OFFSET_SEC)
          : null;
        const createdMs = Number.isFinite(rawCreated) && rawCreated > 0
          ? Math.floor((rawCreated + SAFARI_EPOCH_OFFSET_SEC) * 1000)
          : 0;

        out.push({
          browser: "Safari",
          profile: "Default",
          host: domain,
          value,
          expiry: resolveEffectiveExpiry(cookieExp, value),
          lastAccessMs: createdMs,
        });
      }
    }
    pageStart = pageEnd;
  }

  return out;
}

function defaultSafariCookieFiles(): string[] {
  const home = os.homedir();
  return [
    path.join(home, "Library", "Containers", "com.apple.Safari", "Data", "Library", "Cookies", "Cookies.binarycookies"),
    path.join(home, "Library", "Cookies", "Cookies.binarycookies"),
  ];
}

/**
 * Scan local Chromium and Safari cookie stores for all matching, unexpired cookies
 *
 * @param name Cookie name to look for
 * @param hostSuffix Host suffix the cookie must match (e.g. "u1s1app.com")
 * @param options Optional overrides for tests
 * @return Discovered cookies sorted freshest-first plus diagnostics
 */
export function scanBrowserCookies(
  name: string,
  hostSuffix: string,
  options: BrowserCookieScanOptions = {},
): BrowserCookieScanResult {
  const isCustomRun = Boolean(options.brands || options.safariFiles);
  if (process.platform !== "darwin" && !isCustomRun) {
    return {
      cookies: [],
      scannedStores: 0,
      message:
        "Automatic cookie import is currently supported on macOS browsers only; please use Paste session instead.",
    };
  }

  const nowSec = options.now ?? Math.floor(Date.now() / 1000);
  const base = path.join(os.homedir(), "Library", "Application Support");
  const brands = options.brands ?? CHROMIUM_BRANDS.map((brand) => ({
    name: brand.name,
    userDataDir: path.join(base, ...brand.root),
    safeStorageService: brand.safeStorageService,
  }));
  const resolveKey = options.resolveKey ?? safeStorageKey;

  let scannedStores = 0;
  let expiredMatches = 0;
  let hasAppBound = false;
  let hasKeychainDenied = false;
  let warning: string | undefined;
  const discovered: BrowserCookieCandidate[] = [];

  for (const brand of brands) {
    const databases = profileCookieDatabases(brand.userDataDir);
    if (databases.length === 0) continue;

    // Delay Keychain lookup until at least one profile DB holds an encrypted matching row
    let cachedBrandKey: Buffer | null | undefined;
    const ensureKey = () => {
      if (cachedBrandKey !== undefined) return cachedBrandKey;
      cachedBrandKey = resolveKey(brand.safeStorageService);
      if (!cachedBrandKey) hasKeychainDenied = true;
      return cachedBrandKey;
    };

    for (const { profile, dbPath } of databases) {
      const rows = readCookieRows(dbPath, name, hostSuffix);
      if (rows === null) continue;
      scannedStores += 1;

      for (const row of rows) {
        let value = row.plainValue;
        if (!value && row.encrypted.length > 0) {
          if (isAppBoundBlob(row.encrypted)) {
            hasAppBound = true;
            continue;
          }
          const key = ensureKey();
          if (!key) continue;
          value = decryptChromiumCookie(row.encrypted, row.host, key) || "";
        }
        if (!value) continue;

        const effectiveExpiry = resolveEffectiveExpiry(row.expiry, value);
        if (effectiveExpiry !== null && effectiveExpiry <= nowSec) {
          expiredMatches += 1;
          continue;
        }

        discovered.push({
          browser: brand.name,
          profile,
          host: row.host,
          value,
          expiry: effectiveExpiry,
          lastAccessMs: row.lastAccessMs,
        });
      }
    }
  }

  const safariFiles = options.safariFiles ?? defaultSafariCookieFiles();
  for (const file of safariFiles) {
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || !stat.size || stat.size > MAX_SAFARI_FILE_BYTES) continue;
      const buf = fs.readFileSync(file);
      scannedStores += 1;
      for (const hit of parseSafariBinaryCookies(buf, name, hostSuffix)) {
        if (hit.expiry !== null && hit.expiry <= nowSec) {
          expiredMatches += 1;
          continue;
        }
        discovered.push({
          ...hit,
          lastAccessMs: hit.lastAccessMs || Math.floor(stat.mtimeMs),
        });
      }
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === "EACCES" || code === "EPERM") {
        warning = SAFARI_PERMISSION_MESSAGE;
      }
    }
  }

  discovered.sort((a, b) => {
    const accessDiff = b.lastAccessMs - a.lastAccessMs;
    if (accessDiff !== 0) return accessDiff;
    return (b.expiry ?? Number.MAX_SAFE_INTEGER) - (a.expiry ?? Number.MAX_SAFE_INTEGER);
  });

  // Deduplicate identical session tokens while keeping the freshest browser/profile attribution
  const seenValues = new Set<string>();
  const uniqueCookies: BrowserCookieCandidate[] = [];
  for (const item of discovered) {
    if (seenValues.has(item.value)) continue;
    seenValues.add(item.value);
    uniqueCookies.push(item);
  }

  const allExpired = uniqueCookies.length === 0 && expiredMatches > 0;
  let message: string | undefined;
  if (uniqueCookies.length === 0) {
    if (warning && scannedStores === 0) {
      message = warning;
    } else if (hasKeychainDenied) {
      message =
        "Could not access browser Safe Storage in macOS Keychain. Approve the Keychain prompt, or use Paste session instead.";
    } else if (hasAppBound) {
      message =
        "Browser uses App-Bound cookie encryption that cannot be read directly; please use Paste session instead.";
    } else if (allExpired) {
      message = "The dashboard session found in your browser has expired; please sign in again.";
    } else if (scannedStores === 0) {
      message = warning || "No Chrome, Edge, Brave or Safari cookie store was found.";
    } else {
      message =
        warning ||
        "No dashboard session found in Chrome, Edge, Brave or Safari. Sign in to the site first, or use Paste session.";
    }
  }

  return {
    cookies: uniqueCookies,
    scannedStores,
    ...(warning ? { warning } : {}),
    ...(message ? { message } : {}),
    ...(hasAppBound ? { hasAppBound: true } : {}),
    ...(hasKeychainDenied ? { hasKeychainDenied: true } : {}),
    ...(allExpired ? { allExpired: true } : {}),
  };
}

/**
 * Find a dashboard cookie across installed Chromium and Safari browsers
 *
 * @param name Cookie name to look for
 * @param hostSuffix Host suffix the cookie must match (e.g. "u1s1app.com")
 * @return Matching hits sorted freshest-first, with browser name and decrypted value
 */
export function findBrowserCookie(name: string, hostSuffix: string): BrowserCookieHit[] {
  return scanBrowserCookies(name, hostSuffix).cookies.map((hit) => ({
    browser: hit.browser,
    value: hit.value,
  }));
}
