import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  decryptChromiumCookie,
  parseSafariBinaryCookies,
  scanBrowserCookies,
} from "@/lib/browserCookies";

const CHROMIUM_EPOCH_OFFSET_SEC = 11644473600;
const SAFARI_EPOCH_OFFSET_SEC = 978307200;
const NOW_SEC = 1_800_000_000;

let tempDir: string;

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-cookie-test-"));
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

function makeJwt(claims: Record<string, unknown>) {
  const enc = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${enc({ alg: "HS256", typ: "JWT" })}.${enc(claims)}.sig`;
}

function makeBinaryCookies(
  records: Array<{ domain: string; name: string; value: string; expiresSec: number }>,
): Buffer {
  const cookieBuffers = records.map((rec) => {
    const domainBuf = Buffer.from(`${rec.domain}\0`, "utf8");
    const nameBuf = Buffer.from(`${rec.name}\0`, "utf8");
    const pathBuf = Buffer.from("/\0", "utf8");
    const valueBuf = Buffer.from(`${rec.value}\0`, "utf8");

    const urlOffset = 56;
    const nameOffset = urlOffset + domainBuf.length;
    const pathOffset = nameOffset + nameBuf.length;
    const valueOffset = pathOffset + pathBuf.length;
    const totalSize = valueOffset + valueBuf.length;

    const buf = Buffer.alloc(totalSize);
    buf.writeUInt32LE(totalSize, 0);
    buf.writeUInt32LE(0, 8);
    buf.writeUInt32LE(urlOffset, 16);
    buf.writeUInt32LE(nameOffset, 20);
    buf.writeUInt32LE(pathOffset, 24);
    buf.writeUInt32LE(valueOffset, 28);
    buf.writeDoubleLE(rec.expiresSec - SAFARI_EPOCH_OFFSET_SEC, 40);
    buf.writeDoubleLE(NOW_SEC - 100 - SAFARI_EPOCH_OFFSET_SEC, 48);
    domainBuf.copy(buf, urlOffset);
    nameBuf.copy(buf, nameOffset);
    pathBuf.copy(buf, pathOffset);
    valueBuf.copy(buf, valueOffset);
    return buf;
  });

  const pageHeaderSize = 8 + cookieBuffers.length * 4;
  const pageSize =
    pageHeaderSize + cookieBuffers.reduce((acc, b) => acc + b.length, 0) + 4;
  const page = Buffer.alloc(pageSize);
  page.writeUInt32BE(0x00000100, 0);
  page.writeUInt32LE(cookieBuffers.length, 4);
  let cursor = pageHeaderSize;
  for (let i = 0; i < cookieBuffers.length; i++) {
    page.writeUInt32LE(cursor, 8 + i * 4);
    cookieBuffers[i].copy(page, cursor);
    cursor += cookieBuffers[i].length;
  }

  const header = Buffer.alloc(12);
  header.write("cook", 0, "ascii");
  header.writeUInt32BE(1, 4);
  header.writeUInt32BE(page.length, 8);
  return Buffer.concat([header, page]);
}

// Mirror Chromium's macOS scheme: AES-128-CBC with a space-filled IV, a "v10"
// prefix, and an optional SHA-256 host hash ahead of the plaintext
describe("decryptChromiumCookie", () => {
  const key = crypto.createHash("sha256").update("fixture-key").digest().subarray(0, 16);
  const host = "u1s1app.com";
  const iv = Buffer.alloc(16, 0x20);

  function encrypt(plain: Buffer, prefix = "v10") {
    const cipher = crypto.createCipheriv("aes-128-cbc", key, iv);
    return Buffer.concat([Buffer.from(prefix), cipher.update(plain), cipher.final()]);
  }

  it("strips the host hash and returns the cookie value", () => {
    const hostHash = crypto.createHash("sha256").update(host).digest();
    const encrypted = encrypt(Buffer.concat([hostHash, Buffer.from("eyJ.session.value")]));
    expect(decryptChromiumCookie(encrypted, host, key)).toBe("eyJ.session.value");
  });

  it("handles short legacy values that carry no host hash", () => {
    const encrypted = encrypt(Buffer.from("legacy-value"));
    expect(decryptChromiumCookie(encrypted, host, key)).toBe("legacy-value");
  });

  it("rejects App-Bound encrypted values", () => {
    expect(decryptChromiumCookie(encrypt(Buffer.from("x"), "v20"), host, key)).toBeNull();
  });

  it("returns null when the key does not match", () => {
    const wrong = crypto.createHash("sha256").update("another-key").digest().subarray(0, 16);
    expect(decryptChromiumCookie(encrypt(Buffer.from("secret")), host, wrong)).toBeNull();
  });
});

describe("scanBrowserCookies", () => {
  const key = crypto.createHash("sha256").update("chrome-key").digest().subarray(0, 16);
  const iv = Buffer.alloc(16, 0x20);

  function encryptForHost(host: string, value: string, prefix = "v10") {
    const hostHash = crypto.createHash("sha256").update(host).digest();
    const cipher = crypto.createCipheriv("aes-128-cbc", key, iv);
    return Buffer.concat([
      Buffer.from(prefix),
      cipher.update(Buffer.concat([hostHash, Buffer.from(value)])),
      cipher.final(),
    ]);
  }

  function createCookieDb(dbPath: string, withWal = false) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    const db = new DatabaseSync(dbPath);
    if (withWal) db.exec("PRAGMA journal_mode = WAL;");
    db.exec(
      "CREATE TABLE cookies (" +
        "host_key TEXT NOT NULL, " +
        "name TEXT NOT NULL, " +
        "value TEXT NOT NULL DEFAULT '', " +
        "encrypted_value BLOB NOT NULL, " +
        "expires_utc INTEGER NOT NULL DEFAULT 0, " +
        "last_access_utc INTEGER NOT NULL DEFAULT 0, " +
        "creation_utc INTEGER NOT NULL DEFAULT 0" +
        ");",
    );
    return db;
  }

  function toWebkitUs(unixSec: number) {
    return (unixSec + CHROMIUM_EPOCH_OFFSET_SEC) * 1_000_000;
  }

  it("reads freshly signed-in sessions residing only in the Chromium WAL journal", () => {
    const userDataDir = path.join(tempDir, "Chrome");
    const dbPath = path.join(userDataDir, "Default", "Network", "Cookies");
    const db = createCookieDb(dbPath, true);
    const oldToken = makeJwt({ exp: NOW_SEC + 3600, sub: "old" });
    const freshWalToken = makeJwt({ exp: NOW_SEC + 7200, sub: "fresh" });

    try {
      db.prepare(
        "INSERT INTO cookies VALUES (?, ?, '', ?, ?, ?, ?)",
      ).run(
        ".u1s1app.com",
        "u1s1_session",
        encryptForHost(".u1s1app.com", oldToken),
        toWebkitUs(NOW_SEC + 3600),
        toWebkitUs(NOW_SEC - 500),
        toWebkitUs(NOW_SEC - 500),
      );
      db.exec("PRAGMA wal_checkpoint(TRUNCATE);");

      // Insert a newer session that lives exclusively inside Cookies-wal while the browser is open
      db.prepare(
        "INSERT INTO cookies VALUES (?, ?, '', ?, ?, ?, ?)",
      ).run(
        "u1s1app.com",
        "u1s1_session",
        encryptForHost("u1s1app.com", freshWalToken),
        toWebkitUs(NOW_SEC + 7200),
        toWebkitUs(NOW_SEC - 10),
        toWebkitUs(NOW_SEC - 10),
      );

      const res = scanBrowserCookies("u1s1_session", "u1s1app.com", {
        now: NOW_SEC,
        brands: [{ name: "Chrome", userDataDir, safeStorageService: "Chrome Safe Storage" }],
        safariFiles: [],
        resolveKey: () => key,
      });

      expect(res.cookies.map((c) => c.value)).toEqual([freshWalToken, oldToken]);
      expect(res.cookies[0]).toMatchObject({ browser: "Chrome", profile: "Default" });
    } finally {
      db.close();
    }
  });

  it("ignores evil lookalike hosts, expired cookies, and avoids Keychain prompts when no rows match", () => {
    const userDataDir = path.join(tempDir, "Edge");
    const dbPath = path.join(userDataDir, "Default", "Network", "Cookies");
    const db = createCookieDb(dbPath);
    let keychainLookups = 0;

    try {
      db.prepare(
        "INSERT INTO cookies VALUES (?, ?, '', ?, ?, ?, ?)",
      ).run(
        ".evil-u1s1app.com",
        "u1s1_session",
        encryptForHost(".evil-u1s1app.com", makeJwt({ exp: NOW_SEC + 3600 })),
        toWebkitUs(NOW_SEC + 3600),
        toWebkitUs(NOW_SEC),
        toWebkitUs(NOW_SEC),
      );
    } finally {
      db.close();
    }

    const res = scanBrowserCookies("u1s1_session", "u1s1app.com", {
      now: NOW_SEC,
      brands: [{ name: "Edge", userDataDir, safeStorageService: "Microsoft Edge Safe Storage" }],
      safariFiles: [],
      resolveKey: () => {
        keychainLookups += 1;
        return key;
      },
    });

    expect(res.cookies).toEqual([]);
    expect(keychainLookups).toBe(0);
  });

  it("reports App-Bound v20 encryption clearly", () => {
    const userDataDir = path.join(tempDir, "Chrome");
    const dbPath = path.join(userDataDir, "Profile 1", "Network", "Cookies");
    const db = createCookieDb(dbPath);
    try {
      db.prepare(
        "INSERT INTO cookies VALUES (?, ?, '', ?, ?, ?, ?)",
      ).run(
        ".u1s1.dev",
        "u1s1_session",
        encryptForHost(".u1s1.dev", makeJwt({ exp: NOW_SEC + 3600 }), "v20"),
        toWebkitUs(NOW_SEC + 3600),
        toWebkitUs(NOW_SEC),
        toWebkitUs(NOW_SEC),
      );
    } finally {
      db.close();
    }

    const res = scanBrowserCookies("u1s1_session", "u1s1.dev", {
      now: NOW_SEC,
      brands: [{ name: "Chrome", userDataDir, safeStorageService: "Chrome Safe Storage" }],
      safariFiles: [],
      resolveKey: () => key,
    });

    expect(res.cookies).toEqual([]);
    expect(res.hasAppBound).toBe(true);
    expect(res.message).toContain("App-Bound");
  });

  it("parses Safari Cookies.binarycookies and ignores expired or foreign entries", () => {
    const activeToken = makeJwt({ exp: NOW_SEC + 3600, sub: "safari-user" });
    const expiredToken = makeJwt({ exp: NOW_SEC - 10, sub: "expired" });
    const foreignToken = makeJwt({ exp: NOW_SEC + 3600, sub: "evil" });

    const binary = makeBinaryCookies([
      { domain: ".u1s1.dev", name: "u1s1_session", value: activeToken, expiresSec: NOW_SEC + 3600 },
      { domain: ".u1s1.dev", name: "u1s1_session", value: expiredToken, expiresSec: NOW_SEC - 10 },
      { domain: ".evil-u1s1.dev", name: "u1s1_session", value: foreignToken, expiresSec: NOW_SEC + 3600 },
    ]);

    const parsed = parseSafariBinaryCookies(binary, "u1s1_session", "u1s1.dev");
    expect(parsed.map((c) => c.value)).toEqual([activeToken, expiredToken]);

    const safariFile = path.join(tempDir, "Cookies.binarycookies");
    fs.writeFileSync(safariFile, binary);

    const res = scanBrowserCookies("u1s1_session", "u1s1.dev", {
      now: NOW_SEC,
      brands: [],
      safariFiles: [safariFile],
    });
    expect(res.cookies).toHaveLength(1);
    expect(res.cookies[0]).toMatchObject({
      browser: "Safari",
      profile: "Default",
      value: activeToken,
    });
  });

  it("bridges u1s1 and u1s1-cn through findBrowserSessions with Safari store lookup", async () => {
    const tokenCn = makeJwt({ exp: NOW_SEC + 3600, sub: "u1s1-cn-user", email: "cn@example.com" });
    const safariPath = path.join(
      tempDir,
      "Library",
      "Containers",
      "com.apple.Safari",
      "Data",
      "Library",
      "Cookies",
      "Cookies.binarycookies",
    );
    fs.mkdirSync(path.dirname(safariPath), { recursive: true });
    fs.writeFileSync(
      safariPath,
      makeBinaryCookies([
        { domain: ".u1s1app.com", name: "u1s1_session", value: tokenCn, expiresSec: NOW_SEC + 3600 },
      ]),
    );

    const { vi } = await import("vitest");
    const homedirSpy = vi.spyOn(os, "homedir").mockReturnValue(tempDir);
    vi.stubGlobal("process", Object.create(process, { platform: { value: "darwin" } }));

    try {
      const { findBrowserSessions } = await import("@/lib/providerLinkStorage");
      const cnResult = findBrowserSessions("u1s1-cn", NOW_SEC);
      expect(cnResult.tokens).toHaveLength(1);
      expect(cnResult.tokens[0]).toMatchObject({
        token: tokenCn,
        browser: "Safari",
        profile: "Default",
        claims: { userId: "u1s1-cn-user", email: "cn@example.com" },
      });

      const globalResult = findBrowserSessions("u1s1", NOW_SEC);
      expect(globalResult.tokens).toEqual([]);
      expect(globalResult.message).toContain("u1s1.dev");
    } finally {
      homedirSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });
});
