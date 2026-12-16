/**
 * Reading the dashboard token out of a browser's localStorage store.
 *
 * The scan has to find the token in a LevelDB file, ignore unrelated JWTs, and
 * never return an expired one.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

import {
  findBrowserSessions,
  findDashboardToken,
  findDashboardTokens,
} from "@/lib/providerLinkStorage";

function makeJwt(claims: Record<string, unknown>) {
  const enc = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${enc({ alg: "HS256", typ: "JWT" })}.${enc(claims)}.signature`;
}

const NOW = 1_800_000_000;
const future = { exp: NOW + 3600, sub: "user" };
const past = { exp: NOW - 3600, sub: "user" };

let dir: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-store-"));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

function writeStore(name: string, text: string) {
  fs.writeFileSync(path.join(dir, name), Buffer.from(text, "utf8"));
}

describe("Safari dashboard sessions", () => {
  let webKit: string;

  beforeEach(() => {
    vi.spyOn(os, "homedir").mockReturnValue(dir);
    vi.stubGlobal("process", Object.create(process, { platform: { value: "darwin" } }));
    webKit = path.join(dir, "Library", "Containers", "com.apple.Safari", "Data", "Library", "WebKit");
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  function writeWebKitStorage(root: string, origin: string, key: string, token: string) {
    const salt = Buffer.from("test-slt");
    const hash = createHash("sha256").update(origin).update(salt).digest("base64url");
    const storage = path.join(root, hash, hash, "LocalStorage");
    fs.mkdirSync(storage, { recursive: true });
    fs.writeFileSync(path.join(root, "salt"), salt);
    const db = new DatabaseSync(path.join(storage, "localstorage.sqlite3"));
    db.exec("PRAGMA journal_mode = WAL; CREATE TABLE ItemTable (key TEXT UNIQUE, value BLOB NOT NULL)");
    db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run(key, Buffer.from(token, "utf16le"));
    return db;
  }

  it("discovers the default and named profiles alongside Chromium and ignores other origins and keys", () => {
    const token = makeJwt({ ...future, sub: "safari-default" });
    const profileToken = makeJwt({ ...future, sub: "safari-profile" });
    const chromeToken = makeJwt({ ...future, sub: "chrome" });
    const defaultRoot = path.join(webKit, "WebsiteData", "Default");
    const profileId = "5604e6f5-02ed-4e40-8249-63de7bc986c8";
    const profileRoot = path.join(webKit, "WebsiteDataStore", profileId, "Origins");
    const db = writeWebKitStorage(defaultRoot, "https://xingchiapi.com", "auth_token", token);
    try {
      db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run("unrelated", makeJwt(future));
      writeWebKitStorage(defaultRoot, "https://evil-xingchiapi.com", "auth_token", makeJwt(future)).close();
      writeWebKitStorage(profileRoot, "https://xingchiapi.com", "access_token", profileToken).close();
      const chromeDir = path.join(dir, "Library", "Application Support", "Google", "Chrome", "Default", "Local Storage", "leveldb");
      fs.mkdirSync(chromeDir, { recursive: true });
      fs.writeFileSync(path.join(chromeDir, "000001.log"), `_https://xingchiapi.com\x00auth:${chromeToken}`);

      const result = findDashboardTokens(NOW);
      expect(result.tokens).toHaveLength(3);
      expect(result.tokens).toEqual(expect.arrayContaining([
        expect.objectContaining({ token, browser: "Safari", profile: "Default" }),
        expect.objectContaining({ token: profileToken, browser: "Safari", profile: "Profile 5604e6f5" }),
        expect.objectContaining({ token: chromeToken, browser: "Chrome" }),
      ]));
    } finally {
      db.close();
    }
  });

  it("reads the legacy origin-named database and filters expired tokens", () => {
    const storage = path.join(webKit, "WebsiteData", "LocalStorage");
    fs.mkdirSync(storage, { recursive: true });
    const db = new DatabaseSync(path.join(storage, "https_xingchiapi.com_0.localstorage"));
    db.exec("CREATE TABLE ItemTable (key TEXT UNIQUE, value BLOB NOT NULL)");
    db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run("auth_token", Buffer.from(makeJwt(past), "utf16le"));
    const token = makeJwt(future);
    db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run("token", Buffer.from(token, "utf16le"));
    db.close();

    expect(findDashboardTokens(NOW).tokens).toEqual([
      expect.objectContaining({ token, browser: "Safari", profile: "Default" }),
    ]);
  });

  it("recovers expired Safari XingchiAPI auth_token when paired with a standalone refresh_token", () => {
    const expiredToken = makeJwt({ exp: NOW - 3600, user_id: 90142, email: "568123016@qq.com" });
    const defaultRoot = path.join(webKit, "WebsiteData", "Default");
    const db = writeWebKitStorage(defaultRoot, "https://xingchiapi.com", "auth_token", expiredToken);
    try {
      db.prepare("INSERT INTO ItemTable VALUES (?, ?)").run(
        "refresh_token",
        Buffer.from("rt-safari-valid-67chars", "utf16le"),
      );
      const res = findDashboardTokens(NOW);
      expect(res.tokens).toHaveLength(1);
      expect(res.tokens[0]).toMatchObject({
        token: expiredToken,
        refreshToken: "rt-safari-valid-67chars",
        browser: "Safari",
        profile: "Default",
        claims: { userId: "90142", email: "568123016@qq.com" },
      });
    } finally {
      db.close();
    }
  });

  it("reports denied Safari access without discarding accounts from Edge", () => {
    const readFile = fs.readFileSync.bind(fs);
    const deniedFile = path.join(webKit, "WebsiteData", "Default", "salt");
    vi.spyOn(fs, "readFileSync").mockImplementation((file, options) => {
      if (file === deniedFile) throw Object.assign(new Error("permission denied"), { code: "EPERM" });
      return readFile(file, options);
    });
    const edgeDir = path.join(dir, "Library", "Application Support", "Microsoft Edge", "Default", "Local Storage", "leveldb");
    fs.mkdirSync(edgeDir, { recursive: true });
    const token = makeJwt(future);
    fs.writeFileSync(path.join(edgeDir, "000001.log"), `_https://xingchiapi.com\x00auth:${token}`);

    const result = findDashboardTokens(NOW);
    expect(result.tokens).toEqual([expect.objectContaining({ token, browser: "Edge" })]);
    expect(result.warning).toContain("macOS denied access to Safari");
  });
});

function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let v = value;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v = Math.floor(v / 128);
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

function encodeSnappyLiteral(data: Buffer): Buffer {
  const parts: Buffer[] = [encodeVarint(data.length)];
  for (let i = 0; i < data.length; i += 60) {
    const chunk = data.subarray(i, Math.min(data.length, i + 60));
    parts.push(Buffer.from([(chunk.length - 1) << 2]), chunk);
  }
  return Buffer.concat(parts);
}

function encodePrefixBlock(entries: Array<[Buffer, Buffer]>, usePrefixCompression = true): Buffer {
  const parts: Buffer[] = [];
  let lastKey = Buffer.alloc(0);
  for (const [key, value] of entries) {
    let shared = 0;
    if (usePrefixCompression) {
      const limit = Math.min(lastKey.length, key.length);
      while (shared < limit && lastKey[shared] === key[shared]) shared++;
    }
    const delta = key.subarray(shared);
    parts.push(encodeVarint(shared), encodeVarint(delta.length), encodeVarint(value.length), delta, value);
    lastKey = key;
  }
  const restarts = Buffer.alloc(8);
  restarts.writeUInt32LE(0, 0);
  restarts.writeUInt32LE(1, 4);
  parts.push(restarts);
  return Buffer.concat(parts);
}

function makeInternalKey(userKey: Buffer, seq: bigint, valueType: 0 | 1): Buffer {
  const trailer = Buffer.alloc(8);
  trailer.writeBigUInt64LE((seq << 8n) | BigInt(valueType), 0);
  return Buffer.concat([userKey, trailer]);
}

function buildSstable(
  records: Array<{ userKey: Buffer; value: Buffer; seq: bigint; valueType: 0 | 1 }>,
  compressedDataPayload?: Buffer,
): Buffer {
  const blockEntries = records.map(
    (r) => [makeInternalKey(r.userKey, r.seq, r.valueType), r.value] as [Buffer, Buffer],
  );
  const rawDataBlock = encodePrefixBlock(blockEntries);
  const dataPayload = compressedDataPayload ?? encodeSnappyLiteral(rawDataBlock);
  const dataType = Buffer.from([0x01]); // Snappy compression
  const dataCrc = Buffer.alloc(4);
  const dataHandle = Buffer.concat([encodeVarint(0), encodeVarint(dataPayload.length)]);

  const lastInternalKey = blockEntries[blockEntries.length - 1][0];
  const rawIndexBlock = encodePrefixBlock([[lastInternalKey, dataHandle]], false);
  const indexOffset = dataPayload.length + 5;
  const indexType = Buffer.from([0x00]); // Uncompressed
  const indexCrc = Buffer.alloc(4);

  const metaHandle = Buffer.concat([encodeVarint(0), encodeVarint(0)]);
  const indexHandle = Buffer.concat([encodeVarint(indexOffset), encodeVarint(rawIndexBlock.length)]);
  const footer = Buffer.alloc(48);
  metaHandle.copy(footer, 0);
  indexHandle.copy(footer, metaHandle.length);
  Buffer.from([0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb]).copy(footer, 40);

  return Buffer.concat([
    dataPayload,
    dataType,
    dataCrc,
    rawIndexBlock,
    indexType,
    indexCrc,
    footer,
  ]);
}

function buildWalLog(
  baseSeq: bigint,
  ops: Array<{ type: 0 | 1; userKey: Buffer; value?: Buffer }>,
): Buffer {
  const batchParts: Buffer[] = [];
  const header = Buffer.alloc(12);
  header.writeBigUInt64LE(baseSeq, 0);
  header.writeUInt32LE(ops.length, 8);
  batchParts.push(header);
  for (const op of ops) {
    batchParts.push(Buffer.from([op.type]), encodeVarint(op.userKey.length), op.userKey);
    if (op.type === 1) {
      const val = op.value ?? Buffer.alloc(0);
      batchParts.push(encodeVarint(val.length), val);
    }
  }
  const batch = Buffer.concat(batchParts);
  const recHeader = Buffer.alloc(7);
  recHeader.writeUInt32LE(0, 0);
  recHeader.writeUInt16LE(batch.length, 4);
  recHeader.writeUInt8(1, 6); // Full WAL record
  return Buffer.concat([recHeader, batch]);
}

describe("findDashboardToken", () => {
  it("finds an unexpired token next to the provider origin", () => {
    writeStore("000003.log", `_https://xingchiapi.com\x00auth:${makeJwt(future)}`);
    const result = findDashboardToken(NOW, [dir]);
    expect(result.token).toBe(makeJwt(future));
  });

  it("also finds a token stored as UTF-16", () => {
    const token = makeJwt(future);
    const text = `_https://xingchiapi.com\x00auth:${token}`;
    fs.writeFileSync(path.join(dir, "000004.ldb"), Buffer.from(text, "utf16le"));
    const result = findDashboardToken(NOW, [dir]);
    expect(result.token).toBe(token);
  });

  it("finds a UTF-16 token starting at an odd byte offset", () => {
    const token = makeJwt(future);
    const text = `_https://xingchiapi.com\x00auth:${token}`;
    const shifted = Buffer.concat([Buffer.from([0x01]), Buffer.from(text, "utf16le")]);
    fs.writeFileSync(path.join(dir, "000008.ldb"), shifted);
    const result = findDashboardToken(NOW, [dir]);
    expect(result.token).toBe(token);
  });

  it("ignores a token that belongs to another origin", () => {
    writeStore("000005.log", `_https://example.com\x00auth:${makeJwt(future)}`);
    const result = findDashboardToken(NOW, [dir]);
    expect(result.token).toBeUndefined();
    expect(result.message).toMatch(/没有找到|未找到/);
  });

  it("does not cross into a neighboring origin record within the context window", () => {
    const otherToken = makeJwt(future);
    writeStore(
      "000009.log",
      `_https://xingchiapi.com\x00theme:dark\x00_https://other.example.com\x00auth:${otherToken}`,
    );
    const result = findDashboardToken(NOW, [dir]);
    expect(result.token).toBeUndefined();
  });

  it("ignores JWT-shaped strings that lack a numeric exp claim", () => {
    const noExp = makeJwt({ sub: "user" });
    writeStore("000010.log", `_https://xingchiapi.com\x00cfg:${noExp}`);
    const result = findDashboardToken(NOW, [dir]);
    expect(result.token).toBeUndefined();
  });

  it("refuses an expired token and says why", () => {
    writeStore("000006.log", `_https://xingchiapi.com\x00auth:${makeJwt(past)}`);
    const result = findDashboardToken(NOW, [dir]);
    expect(result.token).toBeUndefined();
    expect(result.message).toMatch(/过期/);
  });

  it("prefers the token with the furthest expiry", () => {
    const nearer = makeJwt({ exp: NOW + 60 });
    const further = makeJwt({ exp: NOW + 86400 });
    writeStore("000007.log", `_https://xingchiapi.com\x00a:${nearer}\x00b:${further}`);
    const result = findDashboardToken(NOW, [dir]);
    expect(result.token).toBe(further);
  });

  it("reports when no browser store exists at all", () => {
    const result = findDashboardToken(NOW, [path.join(dir, "missing")]);
    expect(result.scannedDirs).toBe(0);
    expect(result.message).toMatch(/没有找到/);
  });

  it("recovers a token from a Snappy + prefix-compressed SSTable (.ldb)", () => {
    const token = makeJwt(future);
    const seedKey = Buffer.from("_https://seed.test/xingchiapi.com\x00\x01k", "latin1");
    const key1 = Buffer.from("_https://xingchiapi.com\x00\x01api-settings", "latin1");
    const key2 = Buffer.from("_https://xingchiapi.com\x00\x01auth_token", "latin1");
    const records: Array<{ userKey: Buffer; value: Buffer; seq: bigint; valueType: 0 | 1 }> = [
      { userKey: seedKey, value: Buffer.from("\x01x", "latin1"), seq: 9n, valueType: 1 },
      { userKey: key1, value: Buffer.from("\x01v1", "latin1"), seq: 10n, valueType: 1 },
      { userKey: key2, value: Buffer.from(`\x01${token}`, "latin1"), seq: 11n, valueType: 1 },
    ];
    const rawWithSeed = encodePrefixBlock(
      records.map((r) => [makeInternalKey(r.userKey, r.seq, r.valueType), r.value] as [Buffer, Buffer]),
    );

    const firstOriginPos = rawWithSeed.indexOf(Buffer.from("xingchiapi.com"));
    const secondOriginPos = rawWithSeed.indexOf(Buffer.from("xingchiapi.com"), seedKey.length);
    expect(firstOriginPos).toBeGreaterThan(0);
    expect(secondOriginPos).toBeGreaterThan(firstOriginPos);

    // Replace the second "xingchiapi.com" with a Snappy copy-2 backreference
    const copyOffset = secondOriginPos - firstOriginPos;
    const beforeSecond = rawWithSeed.subarray(0, secondOriginPos);
    const afterSecond = rawWithSeed.subarray(secondOriginPos + 14);
    const beforeLit = encodeSnappyLiteral(beforeSecond).subarray(encodeVarint(beforeSecond.length).length);
    const copyOp = Buffer.from([((14 - 1) << 2) | 2, copyOffset & 0xff, (copyOffset >> 8) & 0xff]);
    const afterLit = encodeSnappyLiteral(afterSecond).subarray(encodeVarint(afterSecond.length).length);
    const compressedPayload = Buffer.concat([encodeVarint(rawWithSeed.length), beforeLit, copyOp, afterLit]);

    const ldb = buildSstable(records, compressedPayload);
    // Confirm the Snappy-compressed data payload holds "xingchiapi.com" only inside seedKey, not near auth_token
    expect(compressedPayload.indexOf(Buffer.from("xingchiapi.com"), beforeLit.length)).toBe(-1);
    fs.writeFileSync(path.join(dir, "098135.ldb"), ldb);

    const result = findDashboardToken(NOW, [dir]);
    expect(result.token).toBe(token);
  });

  it("ignores deleted keys via WAL tombstones and accepts newer re-login tokens", () => {
    const oldToken = makeJwt({ exp: NOW + 7200, sub: "old" });
    const newToken = makeJwt({ exp: NOW + 3600, sub: "new" });
    const authKey = Buffer.from("_https://xingchiapi.com\x00\x01auth_token", "latin1");

    const ldb = buildSstable([
      { userKey: authKey, value: Buffer.from(`\x01${oldToken}`, "latin1"), seq: 100n, valueType: 1 },
    ]);
    fs.writeFileSync(path.join(dir, "000010.ldb"), ldb);

    // Tombstone with higher sequence suppresses the SSTable token after sign-out
    const logoutWal = buildWalLog(105n, [{ type: 0, userKey: authKey }]);
    fs.writeFileSync(path.join(dir, "000011.log"), logoutWal);
    expect(findDashboardToken(NOW, [dir]).token).toBeUndefined();

    // Subsequent Put with higher sequence recovers the new login token even with earlier exp
    const loginWal = buildWalLog(105n, [
      { type: 0, userKey: authKey },
      { type: 1, userKey: authKey, value: Buffer.from(`\x01${newToken}`, "latin1") },
    ]);
    fs.writeFileSync(path.join(dir, "000011.log"), loginWal);
    expect(findDashboardToken(NOW, [dir]).token).toBe(newToken);
  });

  it("decodes mixed Latin1-key / UTF-16LE-value SSTable entries and rejects partitioned third-party origins", () => {
    const realToken = makeJwt(future);
    const foreignToken = makeJwt({ exp: NOW + 99999, sub: "foreign" });
    const partitionedKey = Buffer.from(
      "_https://challenges.cloudflare.com/^0https://xingchiapi.com\x00\x01auth_token",
      "latin1",
    );
    const spoofedKey = Buffer.from("_https://evil-xingchiapi.com\x00\x01auth_token", "latin1");
    const validKey = Buffer.from("_https://xingchiapi.com\x00\x01auth_token", "latin1");
    const utf16Value = Buffer.concat([Buffer.from([0x00]), Buffer.from(realToken, "utf16le")]);

    const ldb = buildSstable([
      { userKey: partitionedKey, value: Buffer.from(`\x01${foreignToken}`, "latin1"), seq: 1n, valueType: 1 },
      { userKey: spoofedKey, value: Buffer.from(`\x01${foreignToken}`, "latin1"), seq: 2n, valueType: 1 },
      { userKey: validKey, value: utf16Value, seq: 3n, valueType: 1 },
    ]);
    fs.writeFileSync(path.join(dir, "000020.ldb"), ldb);

    const result = findDashboardToken(NOW, [dir]);
    expect(result.token).toBe(realToken);
  });

  it("collects distinct browser profile tokens with labels and deduplicates repeats", () => {
    const aliceToken = makeJwt({ exp: NOW + 3600, sub: "101", email: "alice@example.com", username: "Alice" });
    const bobToken = makeJwt({ exp: NOW + 7200, user_id: 202, email: "bob@example.com", name: "Bob" });

    const chromeProfileDir = path.join(dir, "Google", "Chrome", "Profile 1", "Local Storage", "leveldb");
    const edgeDefaultDir = path.join(dir, "Microsoft Edge", "Default", "Local Storage", "leveldb");
    const chromeDupDir = path.join(dir, "Google", "Chrome", "Profile 2", "Local Storage", "leveldb");
    fs.mkdirSync(chromeProfileDir, { recursive: true });
    fs.mkdirSync(edgeDefaultDir, { recursive: true });
    fs.mkdirSync(chromeDupDir, { recursive: true });

    const authKey = Buffer.from("_https://xingchiapi.com\x00\x01auth_token", "latin1");
    const chromeLdb = path.join(chromeProfileDir, "000010.ldb");
    const edgeLdb = path.join(edgeDefaultDir, "000010.ldb");
    const chromeDupLdb = path.join(chromeDupDir, "000010.ldb");
    fs.writeFileSync(
      chromeLdb,
      buildSstable([{ userKey: authKey, value: Buffer.from(`\x01${aliceToken}`, "latin1"), seq: 1n, valueType: 1 }]),
    );
    fs.writeFileSync(
      edgeLdb,
      buildSstable([{ userKey: authKey, value: Buffer.from(`\x01${bobToken}`, "latin1"), seq: 1n, valueType: 1 }]),
    );
    fs.writeFileSync(
      chromeDupLdb,
      buildSstable([{ userKey: authKey, value: Buffer.from(`\x01${aliceToken}`, "latin1"), seq: 1n, valueType: 1 }]),
    );
    // Keep Profile 1 newer than the duplicate Profile 2 so dedup picks Profile 1 deterministically
    fs.utimesSync(chromeLdb, 1_800_000_020, 1_800_000_020);
    fs.utimesSync(chromeDupLdb, 1_800_000_010, 1_800_000_010);

    const result = findDashboardTokens(NOW, [chromeProfileDir, edgeDefaultDir, chromeDupDir]);
    expect(result.scannedDirs).toBe(3);
    expect(result.tokens).toHaveLength(2);
    expect(result.tokens[0]).toMatchObject({
      token: bobToken,
      browser: "Edge",
      profile: "Default",
      claims: { userId: "202", email: "bob@example.com", username: "Bob" },
    });
    expect(result.tokens[1]).toMatchObject({
      token: aliceToken,
      browser: "Chrome",
      profile: "Profile 1",
      claims: { userId: "101", email: "alice@example.com", username: "Alice" },
    });
  });

  it("extracts FunTokenAPI session JSON with refresh_token and deviceId even after 2h access_token expiry", () => {
    const expiredAccess = makeJwt({ exp: NOW - 120, sub: "34", dev: "web-from-jwt" });
    const originDir = path.join(dir, "Google", "Chrome", "Default", "Local Storage", "leveldb");
    fs.mkdirSync(originDir, { recursive: true });

    const sessionKey = Buffer.from("_https://ai.quqimeng.com\x00\x01funide.console.session.v1", "latin1");
    const deviceKey = Buffer.from("_https://ai.quqimeng.com\x00\x01funide.console.device.v1", "latin1");
    const sessionVal = JSON.stringify({
      access_token: expiredAccess,
      refresh_token: "rt-180d-valid",
    });

    const ldb = buildSstable([
      { userKey: deviceKey, value: Buffer.from("\x01web-device-abc", "latin1"), seq: 1n, valueType: 1 },
      { userKey: sessionKey, value: Buffer.from(`\x01${sessionVal}`, "latin1"), seq: 2n, valueType: 1 },
    ]);
    fs.writeFileSync(path.join(originDir, "000010.ldb"), ldb);

    const res = findBrowserSessions("funtoken-api", NOW, [originDir]);
    expect(res.tokens).toHaveLength(1);
    expect(res.tokens[0]).toMatchObject({
      token: expiredAccess,
      refreshToken: "rt-180d-valid",
      deviceId: "web-device-abc",
      browser: "Chrome",
      profile: "Default",
      claims: { userId: "34", deviceId: "web-from-jwt" },
    });

    // Without refresh_token, an expired FunToken access_token must still be rejected
    const noRefreshLdb = buildSstable([
      {
        userKey: sessionKey,
        value: Buffer.from(`\x01${JSON.stringify({ access_token: expiredAccess })}`, "latin1"),
        seq: 3n,
        valueType: 1,
      },
    ]);
    fs.writeFileSync(path.join(originDir, "000010.ldb"), noRefreshLdb);
    const expiredOnly = findBrowserSessions("funtoken-api", NOW, [originDir]);
    expect(expiredOnly.tokens).toHaveLength(0);
    expect(expiredOnly.message).toMatch(/过期/);
  });

  it("extracts standalone XingchiAPI refresh_token from the same origin even after 24h auth_token expiry", () => {
    const expiredJwt = makeJwt({ exp: NOW - 3600, user_id: 90138, email: "kevin@gmail.com" });
    const originDir = path.join(dir, "Google", "Chrome", "Default", "Local Storage", "leveldb");
    fs.mkdirSync(originDir, { recursive: true });

    const authKey = Buffer.from("_https://xingchiapi.com\x00\x01auth_token", "latin1");
    const refreshKey = Buffer.from("_https://xingchiapi.com\x00\x01refresh_token", "latin1");
    const foreignRefreshKey = Buffer.from("_https://other.xingchiapi.com\x00\x01refresh_token", "latin1");
    const ldb = buildSstable([
      { userKey: foreignRefreshKey, value: Buffer.from("\x01rt-wrong-origin", "latin1"), seq: 1n, valueType: 1 },
      { userKey: authKey, value: Buffer.from(`\x01${expiredJwt}`, "latin1"), seq: 2n, valueType: 1 },
      { userKey: refreshKey, value: Buffer.from("\x01rt-chrome-valid", "latin1"), seq: 3n, valueType: 1 },
    ]);
    fs.writeFileSync(path.join(originDir, "000010.ldb"), ldb);

    const res = findBrowserSessions("xingchiapi", NOW, [originDir]);
    expect(res.tokens).toHaveLength(1);
    expect(res.tokens[0]).toMatchObject({
      token: expiredJwt,
      refreshToken: "rt-chrome-valid",
      browser: "Chrome",
      profile: "Default",
      claims: { userId: "90138", email: "kevin@gmail.com" },
    });
  });

  it("extracts OpenMinds auth_token and refresh_token from openminds.one storage", () => {
    const expiredJwt = makeJwt({ exp: NOW - 3600, user_id: 2863, email: "user@example.com" });
    const originDir = path.join(dir, "Google", "Chrome", "Default", "Local Storage", "leveldb");
    fs.mkdirSync(originDir, { recursive: true });

    const authKey = Buffer.from("_https://openminds.one\x00\x01auth_token", "latin1");
    const refreshKey = Buffer.from("_https://openminds.one\x00\x01refresh_token", "latin1");
    const ldb = buildSstable([
      { userKey: authKey, value: Buffer.from(`\x01${expiredJwt}`, "latin1"), seq: 1n, valueType: 1 },
      { userKey: refreshKey, value: Buffer.from("\x01rt-openminds-valid", "latin1"), seq: 2n, valueType: 1 },
    ]);
    fs.writeFileSync(path.join(originDir, "000010.ldb"), ldb);

    const res = findBrowserSessions("openminds", NOW, [originDir]);
    expect(res.tokens).toHaveLength(1);
    expect(res.tokens[0]).toMatchObject({
      token: expiredJwt,
      refreshToken: "rt-openminds-valid",
      browser: "Chrome",
      profile: "Default",
      claims: { userId: "2863", email: "user@example.com" },
    });
  });

  it("reassembles LevelDB WAL WriteBatch fragments spanning multiple 32KB blocks", () => {
    const jwt = makeJwt({ exp: NOW + 3600, user_id: 3523, email: "wal-span@example.com" });
    const originDir = path.join(dir, "Google", "Chrome", "Default", "Local Storage", "leveldb");
    fs.mkdirSync(originDir, { recursive: true });

    const encodeLenSlice = (buf: Buffer) => Buffer.concat([encodeVarint(buf.length), buf]);
    const authKey = Buffer.from("_https://openminds.one\x00\x01auth_token", "latin1");
    const authVal = Buffer.from(`\x01${jwt}`, "latin1");
    const padKey = Buffer.from("_https://openminds.one\x00\x01auth_user", "latin1");
    const padVal = Buffer.from(`\x01${"x".repeat(3600)}`, "latin1");
    const refreshKey = Buffer.from("_https://openminds.one\x00\x01refresh_token", "latin1");
    const refreshVal = Buffer.from("\x01rt-spanning-wal", "latin1");

    const batchHeader = Buffer.alloc(12);
    batchHeader.writeBigUInt64LE(100n, 0);
    batchHeader.writeUInt32LE(3, 8);
    const fullBatch = Buffer.concat([
      batchHeader,
      Buffer.from([1]),
      encodeLenSlice(authKey),
      encodeLenSlice(authVal),
      Buffer.from([1]),
      encodeLenSlice(padKey),
      encodeLenSlice(padVal),
      Buffer.from([1]),
      encodeLenSlice(refreshKey),
      encodeLenSlice(refreshVal),
    ]);

    const WAL_BLOCK = 32768;
    const prefixOffset = 30000;
    const firstChunkMax = WAL_BLOCK - prefixOffset - 7;
    const firstChunk = fullBatch.subarray(0, firstChunkMax);
    const secondChunk = fullBatch.subarray(firstChunkMax);

    const makeWalRecord = (type: number, payload: Buffer) => {
      const hdr = Buffer.alloc(7);
      hdr.writeUInt32LE(0, 0);
      hdr.writeUInt16LE(payload.length, 4);
      hdr.writeUInt8(type, 6);
      return Buffer.concat([hdr, payload]);
    };

    const block0Pad = Buffer.alloc(prefixOffset);
    // Write a valid dummy 0-item WriteBatch at offset 0 so pre-fragment bytes parse cleanly
    const dummyBatch = Buffer.alloc(12);
    dummyBatch.writeBigUInt64LE(1n, 0);
    dummyBatch.writeUInt32LE(0, 8);
    const dummyRecord = makeWalRecord(1, dummyBatch);
    dummyRecord.copy(block0Pad, 0);
    // Pad the middle with a single kFullType empty batch spanning up to prefixOffset
    const fillerPayload = Buffer.alloc(prefixOffset - dummyRecord.length - 7);
    fillerPayload.writeBigUInt64LE(2n, 0);
    fillerPayload.writeUInt32LE(0, 8);
    makeWalRecord(1, fillerPayload).copy(block0Pad, dummyRecord.length);

    const walBuf = Buffer.concat([
      block0Pad,
      makeWalRecord(2, firstChunk),
      makeWalRecord(4, secondChunk),
    ]);
    fs.writeFileSync(path.join(originDir, "000212.log"), walBuf);

    const res = findBrowserSessions("openminds", NOW, [originDir]);
    expect(res.tokens).toHaveLength(1);
    expect(res.tokens[0]).toMatchObject({
      token: jwt,
      refreshToken: "rt-spanning-wal",
      browser: "Chrome",
      profile: "Default",
      claims: { userId: "3523", email: "wal-span@example.com" },
    });
  });
});
