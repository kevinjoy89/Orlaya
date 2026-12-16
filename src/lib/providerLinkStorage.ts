// Reads a provider's dashboard token out of a browser's localStorage store
//
// Why not launch a helper browser: spawning another app's executable makes macOS
// treat Orlaya as modifying another app, which raises the "隐私与安全性" prompt
// Why not the app webview: the sign-in page may run Turnstile or third-party QR
// challenges that break or require extra prompts inside an embedded WebView
//
// Chromium stores localStorage in a per-profile LevelDB directory where flushed
// SSTables (.ldb) use Snappy block compression and key prefix compression, while
// active WAL logs (.log) use WriteBatch records. Decoding both formats ensures
// tokens remain discoverable after compaction while enforcing exact origin
// isolation and honoring Delete tombstones

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { scanBrowserCookies } from "@/lib/browserCookies";

export type BrowserLinkProviderId = "xingchiapi" | "openminds" | "funtoken-api" | "u1s1" | "u1s1-cn";

type LocalStorageProviderId = "xingchiapi" | "openminds" | "funtoken-api";

interface ProviderStoreSpec {
  originHint: string;
  authKeyRe: RegExp;
  deviceKeyRe?: RegExp;
  refreshKeyRe?: RegExp;
  allowRefreshWithoutAccessExpiry: boolean;
  missingDirMessage: string;
  expiredMessage: string;
  missingCredentialMessage: string;
}

const XINGCHI_AUTH_KEYS = ["auth_token", "access_token", "token"];
const XINGCHI_REFRESH_KEY = "refresh_token";
const SAFARI_PERMISSION_MESSAGE =
  "macOS denied access to Safari website data. To import from Safari, allow Orlaya in System Settings → Privacy & Security → Full Disk Access, then quit and reopen Orlaya.";

const PROVIDER_STORE_SPECS: Record<LocalStorageProviderId, ProviderStoreSpec> = {
  xingchiapi: {
    originHint: "xingchiapi.com",
    authKeyRe: new RegExp(`^(${XINGCHI_AUTH_KEYS.join("|")})$`, "i"),
    refreshKeyRe: /^refresh_token$/i,
    allowRefreshWithoutAccessExpiry: true,
    missingDirMessage: "没有找到 Chrome / Edge / Brave 的本地存储目录",
    expiredMessage: "浏览器里找到的登录令牌已过期，请在浏览器里重新登录星驰API",
    missingCredentialMessage: "浏览器里没有找到星驰API 的登录令牌，请先在浏览器里登录该站点",
  },
  openminds: {
    originHint: "openminds.one",
    authKeyRe: new RegExp(`^(${XINGCHI_AUTH_KEYS.join("|")})$`, "i"),
    refreshKeyRe: /^refresh_token$/i,
    allowRefreshWithoutAccessExpiry: true,
    missingDirMessage: "没有找到 Chrome / Edge / Brave 的本地存储目录",
    expiredMessage: "浏览器里找到的登录令牌已过期，请在浏览器里重新登录 OpenMinds",
    missingCredentialMessage: "浏览器里没有找到 OpenMinds 的登录令牌，请先在浏览器里登录该站点",
  },
  "funtoken-api": {
    originHint: "ai.quqimeng.com",
    authKeyRe: /^funide\.console\.session\.v1$/i,
    deviceKeyRe: /^funide\.console\.device\.v1$/i,
    allowRefreshWithoutAccessExpiry: true,
    missingDirMessage: "没有找到 Chrome / Edge / Brave 的本地存储目录",
    expiredMessage: "浏览器里找到的登录令牌已过期且无法续期，请在浏览器里重新登录 FunTokenAPI",
    missingCredentialMessage: "浏览器里没有找到 FunTokenAPI 的登录会话，请先在浏览器里登录 ai.quqimeng.com",
  },
};

const MAX_FILE_BYTES = 32 * 1024 * 1024;
const MAX_BLOCK_BYTES = 16 * 1024 * 1024;
const CONTEXT_WINDOW_CHARS = 400;
const WAL_BLOCK_SIZE = 32768;
const WAL_HEADER_BYTES = 7;
const SSTABLE_FOOTER_BYTES = 48;
const SSTABLE_MAGIC = Buffer.from([0x57, 0xfb, 0x80, 0x8b, 0x24, 0x75, 0x47, 0xdb]);
const JWT_RE = /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]*/g;
const REFRESH_TOKEN_RE = /"refresh_token"\s*:\s*"([^"]+)"/;

interface LevelDbRecord {
  seq: bigint;
  valueType: number;
  userKey: Buffer;
  value: Buffer;
}

interface MergedRecord extends LevelDbRecord {
  mtimeMs: number;
}

export interface BrowserTokenClaims {
  userId?: string | null;
  email?: string | null;
  username?: string | null;
  deviceId?: string | null;
}

export interface BrowserTokenCandidate {
  token: string;
  refreshToken?: string | null;
  deviceId?: string | null;
  expiry: number | null;
  mtimeMs: number;
  isAuthKey: boolean;
  browser: string;
  profile: string;
  claims: BrowserTokenClaims;
}

/** Collect Default and Profile N leveldb directories under a browser User Data root */
function collectProfileStoreDirs(userDataDir: string): string[] {
  let entries: fs.Dirent[];
  try {
    if (!fs.existsSync(userDataDir)) return [];
    entries = fs.readdirSync(userDataDir, { withFileTypes: true });
  } catch {
    return [];
  }

  const profiles = entries
    .filter((e) => e.isDirectory() && /^(Default|Profile \d+)$/.test(e.name))
    .map((e) => e.name)
    .sort((a, b) => {
      if (a === "Default") return -1;
      if (b === "Default") return 1;
      const numA = Number.parseInt(a.replace("Profile ", ""), 10) || 0;
      const numB = Number.parseInt(b.replace("Profile ", ""), 10) || 0;
      return numA - numB;
    });

  return profiles.map((p) => path.join(userDataDir, p, "Local Storage", "leveldb"));
}

/** LevelDB localStorage directories per browser, most likely first */
function localStoreDirs(): string[] {
  const home = os.homedir();
  let roots: string[];
  if (process.platform === "darwin") {
    const base = path.join(home, "Library", "Application Support");
    roots = [
      path.join(base, "Google", "Chrome"),
      path.join(base, "Microsoft Edge"),
      path.join(base, "BraveSoftware", "Brave-Browser"),
      path.join(base, "Chromium"),
    ];
  } else if (process.platform === "win32") {
    const base = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
    roots = [
      path.join(base, "Google", "Chrome", "User Data"),
      path.join(base, "Microsoft", "Edge", "User Data"),
      path.join(base, "BraveSoftware", "Brave-Browser", "User Data"),
    ];
  } else {
    const config = process.env.XDG_CONFIG_HOME || path.join(home, ".config");
    roots = [
      path.join(config, "google-chrome"),
      path.join(config, "microsoft-edge"),
      path.join(config, "BraveSoftware", "Brave-Browser"),
    ];
  }

  const dirs: string[] = [];
  for (const root of roots) {
    const found = collectProfileStoreDirs(root);
    if (found.length > 0) dirs.push(...found);
    else dirs.push(path.join(root, "Default", "Local Storage", "leveldb"));
  }
  return dirs;
}

/** Read an unsigned varint safely without 32-bit signed truncation */
function readVarint(buf: Buffer, startPos: number): [number, number] | null {
  let pos = startPos;
  let result = 0;
  let multiplier = 1;
  while (pos < buf.length) {
    const byte = buf[pos++];
    result += (byte & 0x7f) * multiplier;
    if ((byte & 0x80) === 0) {
      return Number.isSafeInteger(result) ? [result, pos] : null;
    }
    multiplier *= 128;
    if (!Number.isFinite(multiplier) || pos - startPos > 8) return null;
  }
  return null;
}

/** Decompress a Snappy block payload (varint uncompressed length + literal/copy ops) */
function decompressSnappy(src: Buffer): Buffer | null {
  const lenTuple = readVarint(src, 0);
  if (!lenTuple) return null;
  const [uncompressedLen, start] = lenTuple;
  if (uncompressedLen < 0 || uncompressedLen > MAX_BLOCK_BYTES) return null;

  const out = Buffer.allocUnsafe(uncompressedLen);
  let srcPos = start;
  let outPos = 0;

  while (srcPos < src.length) {
    const tag = src[srcPos++];
    const type = tag & 0x03;

    if (type === 0) {
      // Literal: 6-bit length code, or 1-4 extra length bytes for longer literals
      let len = (tag >> 2) + 1;
      if (len > 60) {
        const extraBytes = len - 60;
        if (srcPos + extraBytes > src.length) return null;
        len = 0;
        for (let i = 0; i < extraBytes; i++) {
          len += src[srcPos++] * 2 ** (8 * i);
        }
        len += 1;
      }
      if (len <= 0 || srcPos + len > src.length || outPos + len > uncompressedLen) return null;
      src.copy(out, outPos, srcPos, srcPos + len);
      srcPos += len;
      outPos += len;
    } else {
      let copyLen = 0;
      let offset = 0;
      if (type === 1) {
        if (srcPos >= src.length) return null;
        copyLen = ((tag >> 2) & 0x07) + 4;
        offset = ((tag >> 5) << 8) | src[srcPos++];
      } else if (type === 2) {
        if (srcPos + 2 > src.length) return null;
        copyLen = (tag >> 2) + 1;
        offset = src.readUInt16LE(srcPos);
        srcPos += 2;
      } else {
        if (srcPos + 4 > src.length) return null;
        copyLen = (tag >> 2) + 1;
        offset = src.readUInt32LE(srcPos);
        srcPos += 4;
      }
      if (offset <= 0 || offset > outPos || outPos + copyLen > uncompressedLen) return null;
      for (let i = 0; i < copyLen; i++) {
        out[outPos + i] = out[outPos - offset + i];
      }
      outPos += copyLen;
    }
  }

  return outPos === uncompressedLen ? out : null;
}

/** Decode LevelDB 64-bit internal key trailer into sequence number and value type */
function parseInternalKey(key: Buffer): { userKey: Buffer; seq: bigint; valueType: number } | null {
  if (key.length < 8) return null;
  const trailer = key.readBigUInt64LE(key.length - 8);
  return {
    userKey: key.subarray(0, key.length - 8),
    seq: trailer >> 8n,
    valueType: Number(trailer & 0xffn),
  };
}

/** Parse one LevelDB SSTable data block with key prefix compression */
function parseSstableDataBlock(rawBlock: Buffer): LevelDbRecord[] | null {
  if (rawBlock.length < 4) return null;
  const numRestarts = rawBlock.readUInt32LE(rawBlock.length - 4);
  const restartsOffset = rawBlock.length - 4 - numRestarts * 4;
  if (numRestarts === 0 || restartsOffset < 0 || restartsOffset > rawBlock.length - 4) return null;

  const entries: LevelDbRecord[] = [];
  let pos = 0;
  let lastKey = Buffer.alloc(0);

  while (pos < restartsOffset) {
    const sharedTuple = readVarint(rawBlock, pos);
    if (!sharedTuple) return null;
    const unsharedTuple = readVarint(rawBlock, sharedTuple[1]);
    if (!unsharedTuple) return null;
    const valLenTuple = readVarint(rawBlock, unsharedTuple[1]);
    if (!valLenTuple) return null;

    const shared = sharedTuple[0];
    const unshared = unsharedTuple[0];
    const valueLen = valLenTuple[0];
    pos = valLenTuple[1];

    if (shared > lastKey.length || pos + unshared + valueLen > restartsOffset) return null;

    const key = Buffer.allocUnsafe(shared + unshared);
    if (shared > 0) lastKey.copy(key, 0, 0, shared);
    if (unshared > 0) rawBlock.copy(key, shared, pos, pos + unshared);
    pos += unshared;

    const value = Buffer.from(rawBlock.subarray(pos, pos + valueLen));
    pos += valueLen;
    lastKey = key;

    const internal = parseInternalKey(key);
    if (!internal) return null;
    entries.push({ ...internal, value });
  }

  return entries;
}

/** Decode an SSTable block handle (offset + size varints) */
function readBlockHandle(buf: Buffer, startPos: number): { offset: number; size: number; nextPos: number } | null {
  const offsetTuple = readVarint(buf, startPos);
  if (!offsetTuple) return null;
  const sizeTuple = readVarint(buf, offsetTuple[1]);
  if (!sizeTuple) return null;
  return { offset: offsetTuple[0], size: sizeTuple[0], nextPos: sizeTuple[1] };
}

/** Read and optionally Snappy-decompress an SSTable block referenced by offset and size */
function readSstableBlock(fileBuf: Buffer, offset: number, size: number): Buffer | null {
  if (offset < 0 || size < 0 || offset + size + 5 > fileBuf.length) return null;
  const compressionType = fileBuf[offset + size];
  const raw = fileBuf.subarray(offset, offset + size);
  if (compressionType === 0) return raw;
  if (compressionType === 1) return decompressSnappy(raw);
  return null;
}

/** Parse all key/value records from a Chromium LevelDB SSTable (.ldb) */
function parseSstableRecords(fileBuf: Buffer): LevelDbRecord[] | null {
  if (fileBuf.length < SSTABLE_FOOTER_BYTES) return null;
  const footerStart = fileBuf.length - SSTABLE_FOOTER_BYTES;
  if (!fileBuf.subarray(footerStart + SSTABLE_FOOTER_BYTES - 8).equals(SSTABLE_MAGIC)) return null;

  const metaHandle = readBlockHandle(fileBuf, footerStart);
  if (!metaHandle) return null;
  const indexHandle = readBlockHandle(fileBuf, metaHandle.nextPos);
  if (!indexHandle) return null;

  const indexRaw = readSstableBlock(fileBuf, indexHandle.offset, indexHandle.size);
  if (!indexRaw) return null;
  const indexEntries = parseSstableDataBlock(indexRaw);
  if (!indexEntries) return null;

  const out: LevelDbRecord[] = [];
  for (const idxEntry of indexEntries) {
    const dataHandle = readBlockHandle(idxEntry.value, 0);
    if (!dataHandle) continue;
    const dataRaw = readSstableBlock(fileBuf, dataHandle.offset, dataHandle.size);
    if (!dataRaw) continue;
    const rows = parseSstableDataBlock(dataRaw);
    if (!rows) continue;
    out.push(...rows);
  }
  return out;
}

/** Read a length-prefixed LevelDB WriteBatch slice */
function readLengthPrefixedSlice(buf: Buffer, pos: number): [Buffer, number] | null {
  const lenTuple = readVarint(buf, pos);
  if (!lenTuple) return null;
  const [len, dataStart] = lenTuple;
  if (dataStart + len > buf.length) return null;
  return [buf.subarray(dataStart, dataStart + len), dataStart + len];
}

/** Parse one LevelDB WriteBatch payload into Put/Delete records */
function parseWriteBatch(batch: Buffer, out: LevelDbRecord[]): boolean {
  if (batch.length < 12) return false;
  let seq = batch.readBigUInt64LE(0);
  const count = batch.readUInt32LE(8);
  let pos = 12;

  for (let i = 0; i < count; i++) {
    if (pos >= batch.length) return false;
    const kind = batch[pos++];
    const keyTuple = readLengthPrefixedSlice(batch, pos);
    if (!keyTuple) return false;
    const [userKey, afterKey] = keyTuple;
    pos = afterKey;

    if (kind === 1) {
      const valTuple = readLengthPrefixedSlice(batch, pos);
      if (!valTuple) return false;
      const [value, afterVal] = valTuple;
      pos = afterVal;
      out.push({ seq, valueType: 1, userKey: Buffer.from(userKey), value: Buffer.from(value) });
    } else if (kind === 0) {
      out.push({ seq, valueType: 0, userKey: Buffer.from(userKey), value: Buffer.alloc(0) });
    } else {
      return false;
    }
    seq += 1n;
  }
  return true;
}

/** Parse all WriteBatch entries from an active LevelDB WAL log (.log) */
function parseWalLogRecords(fileBuf: Buffer): LevelDbRecord[] | null {
  const out: LevelDbRecord[] = [];
  let validBatches = 0;
  let blockStart = 0;
  // Fragmented WriteBatches span 32KB WAL block boundaries, so keep fragment state across blocks
  let fragmentChunks: Buffer[] = [];
  let inFragment = false;

  while (blockStart < fileBuf.length) {
    const blockEnd = Math.min(blockStart + WAL_BLOCK_SIZE, fileBuf.length);
    let pos = blockStart;

    while (pos + WAL_HEADER_BYTES <= blockEnd) {
      const len = fileBuf.readUInt16LE(pos + 4);
      const type = fileBuf[pos + 6];
      if (type === 0 && len === 0) break;

      const payloadStart = pos + WAL_HEADER_BYTES;
      const payloadEnd = payloadStart + len;
      if (payloadEnd > blockEnd) break;

      const chunk = fileBuf.subarray(payloadStart, payloadEnd);
      pos = payloadEnd;

      if (type === 1) {
        if (parseWriteBatch(chunk, out)) validBatches += 1;
        fragmentChunks = [];
        inFragment = false;
      } else if (type === 2) {
        fragmentChunks = [chunk];
        inFragment = true;
      } else if (type === 3 && inFragment) {
        fragmentChunks.push(chunk);
      } else if (type === 4 && inFragment) {
        fragmentChunks.push(chunk);
        if (parseWriteBatch(Buffer.concat(fragmentChunks), out)) validBatches += 1;
        fragmentChunks = [];
        inFragment = false;
      } else {
        fragmentChunks = [];
        inFragment = false;
      }
    }

    blockStart += WAL_BLOCK_SIZE;
  }

  return validBatches > 0 ? out : null;
}

/** Check whether an origin string belongs strictly to the target provider host */
function isMatchingProviderOrigin(origin: string, originHint: string): boolean {
  if (!origin || origin.includes("^")) return false;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return false;
    const host = url.hostname.toLowerCase();
    return host === originHint || host.endsWith(`.${originHint}`);
  } catch {
    return false;
  }
}

/** Parse Chromium LocalStorage userKey into normalized origin and storage key name */
function parseLocalStorageUserKey(
  userKey: Buffer,
  originHint: string,
): { origin: string; keyName: string } | null {
  if (userKey.length < 2 || userKey[0] !== 0x5f) return null;
  const nulIdx = userKey.indexOf(0x00, 1);
  if (nulIdx < 0) return null;

  const rawOrigin = userKey.subarray(1, nulIdx).toString("latin1");
  if (!isMatchingProviderOrigin(rawOrigin, originHint)) return null;
  const normalizedOrigin = new URL(rawOrigin).origin;

  const keyTail = userKey.subarray(nulIdx + 1);
  let keyName = "";
  if (keyTail.length > 0 && keyTail[0] === 0x00) {
    keyName = keyTail.subarray(1).toString("utf16le");
  } else if (keyTail.length > 0 && keyTail[0] === 0x01) {
    keyName = keyTail.subarray(1).toString("utf8");
  } else {
    keyName = keyTail.toString("utf8");
  }
  return { origin: normalizedOrigin, keyName };
}

/** Decode a plain-text storage scalar (device ID or standalone refresh token) */
function cleanStorageScalar(text: string): string | null {
  const cleaned = [...text]
    .filter((ch) => ch.charCodeAt(0) >= 0x20)
    .join("")
    .trim();
  if (!cleaned) return null;
  if (cleaned.startsWith('"') && cleaned.endsWith('"')) {
    try {
      const parsed = JSON.parse(cleaned);
      if (typeof parsed === "string" && parsed.trim()) return parsed.trim();
    } catch {
      // Keep the raw trimmed string when it is not valid JSON
    }
  }
  return cleaned;
}

function readCleanStorageScalar(value: Buffer): string | null {
  for (const text of decodeStorageValueViews(value)) {
    const cleaned = cleanStorageScalar(text);
    if (cleaned) return cleaned;
  }
  return null;
}

/** Decode Chromium LocalStorage value bytes respecting its 1-byte encoding prefix */
function decodeStorageValueViews(value: Buffer): string[] {
  if (value.length === 0) return [];
  if (value[0] === 0x00) return [value.subarray(1).toString("utf16le")];
  if (value[0] === 0x01) return [value.subarray(1).toString("utf8")];
  return [value.toString("utf8"), value.toString("utf16le")];
}

/** Verify a raw-scan JWT match sits in the provider origin context without crossing another origin */
function hasMatchingOriginContext(text: string, matchStart: number, matchEnd: number, originHint: string): boolean {
  const before = text.slice(Math.max(0, matchStart - CONTEXT_WINDOW_CHARS), matchStart).toLowerCase();
  const after = text.slice(matchEnd, Math.min(text.length, matchEnd + CONTEXT_WINDOW_CHARS)).toLowerCase();
  if (!before.includes(originHint) && !after.includes(originHint)) return false;

  // Fallback raw records are ordered by origin key; reject matches after a later foreign origin
  const originMatches = [...before.matchAll(/https?:\/\/([a-z0-9.-]+)/g)];
  if (originMatches.length > 0) {
    const lastHost = originMatches[originMatches.length - 1][1];
    if (lastHost !== originHint && !lastHost.endsWith(`.${originHint}`)) return false;
  }
  return true;
}

/** Fallback raw scan for non-LevelDB mock fixtures or unframed plain-text logs */
function rawJwtsFromBuffer(buf: Buffer, originHint: string): string[] {
  // LevelDB values include a 1-byte type tag prefix, so UTF-16LE strings may start at odd offsets
  const views = [buf.toString("latin1"), buf.toString("utf16le")];
  if (buf.length > 1) views.push(buf.subarray(1).toString("utf16le"));

  const found = new Set<string>();
  for (const text of views) {
    let match: RegExpExecArray | null;
    JWT_RE.lastIndex = 0;
    while ((match = JWT_RE.exec(text)) !== null) {
      const token = match[0];
      if (!hasMatchingOriginContext(text, match.index, match.index + token.length, originHint)) continue;
      found.add(token);
    }
  }
  return [...found];
}

/** Parse a readable JWT JSON payload without throwing on malformed inputs */
function decodeJwtPayload(token: string): Record<string, unknown> | null {
  try {
    const segment = token.split(".")[1];
    if (!segment) return null;
    const part = segment.replace(/-/g, "+").replace(/_/g, "/");
    const json = JSON.parse(Buffer.from(part, "base64").toString("utf8"));
    return json && typeof json === "object" && !Array.isArray(json)
      ? (json as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** Decoded `exp` claim, or null when the token is not a readable JWT */
function jwtExpiry(token: string): number | null {
  const json = decodeJwtPayload(token);
  return typeof json?.exp === "number" && Number.isFinite(json.exp) ? json.exp : null;
}

function firstNonEmptyClaim(...values: unknown[]): string | null {
  for (const v of values) {
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number" && Number.isFinite(v)) return String(v);
  }
  return null;
}

function jwtClaims(token: string): BrowserTokenClaims {
  const json = decodeJwtPayload(token);
  if (!json) return {};
  return {
    userId: firstNonEmptyClaim(json.sub, json.user_id, json.userId, json.uid, json.id),
    email: firstNonEmptyClaim(json.email),
    username: firstNonEmptyClaim(json.nickname, json.username, json.user_name, json.name),
    deviceId: firstNonEmptyClaim(json.dev, json.device_id, json.deviceId),
  };
}

function extractRefreshTokenFromText(text: string): string | null {
  try {
    const trimmed = text.trim();
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const parsed = JSON.parse(trimmed.slice(start, end + 1));
      if (typeof parsed?.refresh_token === "string" && parsed.refresh_token.trim()) {
        return parsed.refresh_token.trim();
      }
    }
  } catch {
    // Fall back to regex when partial framing noise surrounds JSON
  }
  const match = text.match(REFRESH_TOKEN_RE);
  return match?.[1]?.trim() || null;
}

function inferStoreSource(dir: string): { browser: string; profile: string } {
  const normalized = dir.replace(/\\/g, "/");
  const profileMatch = normalized.match(/\/(Default|Profile \d+)(?:\/|$)/i);
  const profile = profileMatch ? profileMatch[1] : "Default";

  let browser = "Browser";
  if (/google\/chrome|google-chrome/i.test(normalized)) browser = "Chrome";
  else if (/microsoft[ /]edge|microsoft-edge/i.test(normalized)) browser = "Edge";
  else if (/bravesoftware|brave-browser/i.test(normalized)) browser = "Brave";
  else if (/chromium/i.test(normalized)) browser = "Chromium";

  return { browser, profile };
}

/** Extract JWT candidates out of one decoded text view */
function collectJwtsFromText(
  text: string,
  mtimeMs: number,
  isAuthKey: boolean,
  source: { browser: string; profile: string },
  deviceId: string | null,
  out: BrowserTokenCandidate[],
  fallbackRefreshToken: string | null = null,
) {
  const refreshToken = isAuthKey
    ? extractRefreshTokenFromText(text) || fallbackRefreshToken
    : null;
  let match: RegExpExecArray | null;
  JWT_RE.lastIndex = 0;
  while ((match = JWT_RE.exec(text)) !== null) {
    const token = match[0];
    const claims = jwtClaims(token);
    const resolvedDeviceId = deviceId || claims.deviceId || null;
    out.push({
      token,
      ...(refreshToken ? { refreshToken } : {}),
      ...(resolvedDeviceId ? { deviceId: resolvedDeviceId } : {}),
      expiry: jwtExpiry(token),
      mtimeMs,
      isAuthKey,
      browser: source.browser,
      profile: source.profile,
      claims,
    });
  }
}

/** Scan one Chromium LevelDB profile directory combining SSTables, WAL logs, and fallback files */
function scanStoreDirectory(
  dir: string,
  spec: ProviderStoreSpec,
  out: BrowserTokenCandidate[],
): boolean {
  let entries: fs.Dirent[];
  try {
    if (!fs.existsSync(dir)) return false;
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return false;
  }

  const source = inferStoreSource(dir);
  const latestByKey = new Map<string, MergedRecord>();

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    const isLdb = /\.ldb$/i.test(entry.name);
    const isLog = /\.log$/i.test(entry.name);
    if (!isLdb && !isLog) continue;

    const file = path.join(dir, entry.name);
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      continue;
    }
    if (!stat.size || stat.size > MAX_FILE_BYTES) continue;

    let buf: Buffer;
    try {
      buf = fs.readFileSync(file);
    } catch {
      continue;
    }

    const structured = isLdb ? parseSstableRecords(buf) : parseWalLogRecords(buf);
    if (!structured) {
      for (const token of rawJwtsFromBuffer(buf, spec.originHint)) {
        const claims = jwtClaims(token);
        out.push({
          token,
          ...(claims.deviceId ? { deviceId: claims.deviceId } : {}),
          expiry: jwtExpiry(token),
          mtimeMs: stat.mtimeMs,
          isAuthKey: false,
          browser: source.browser,
          profile: source.profile,
          claims,
        });
      }
      continue;
    }

    for (const rec of structured) {
      const keyHex = rec.userKey.toString("hex");
      const prev = latestByKey.get(keyHex);
      if (!prev || rec.seq > prev.seq || (rec.seq === prev.seq && rec.valueType >= prev.valueType)) {
        latestByKey.set(keyHex, {
          ...rec,
          mtimeMs: prev ? Math.max(prev.mtimeMs, stat.mtimeMs) : stat.mtimeMs,
        });
      }
    }
  }

  let profileDeviceId: string | null = null;
  const refreshTokensByOrigin = new Map<string, string>();
  if (spec.deviceKeyRe || spec.refreshKeyRe) {
    for (const record of latestByKey.values()) {
      if (record.valueType !== 1) continue;
      const parsedKey = parseLocalStorageUserKey(record.userKey, spec.originHint);
      if (!parsedKey) continue;
      const keyName = parsedKey.keyName.trim();
      if (spec.deviceKeyRe && !profileDeviceId && spec.deviceKeyRe.test(keyName)) {
        profileDeviceId = readCleanStorageScalar(record.value);
      }
      if (spec.refreshKeyRe && spec.refreshKeyRe.test(keyName)) {
        const refreshToken = readCleanStorageScalar(record.value);
        if (refreshToken) refreshTokensByOrigin.set(parsedKey.origin, refreshToken);
      }
    }
  }

  for (const record of latestByKey.values()) {
    if (record.valueType !== 1) continue;
    const parsedKey = parseLocalStorageUserKey(record.userKey, spec.originHint);
    if (!parsedKey) continue;

    const isAuthKey = spec.authKeyRe.test(parsedKey.keyName.trim());
    const originRefreshToken = isAuthKey
      ? refreshTokensByOrigin.get(parsedKey.origin) || null
      : null;
    for (const text of decodeStorageValueViews(record.value)) {
      collectJwtsFromText(
        text,
        record.mtimeMs,
        isAuthKey,
        source,
        profileDeviceId,
        out,
        originRefreshToken,
      );
    }
  }

  return true;
}

/** Read a sub2api site's first-party localStorage store from each accessible Safari profile */
function scanSafariSub2ApiStores(
  host: string,
  out: BrowserTokenCandidate[],
): { scannedDirs: number; warning?: string } {
  const sqlite = process.getBuiltinModule?.("node:sqlite");
  if (!sqlite) return { scannedDirs: 0 };

  let scannedDirs = 0;
  let warning: string | undefined;
  const handleReadError = (error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EACCES" || code === "EPERM") warning = SAFARI_PERMISSION_MESSAGE;
  };

  const scanDatabase = (file: string, profile: string): boolean => {
    try {
      const stat = fs.lstatSync(file);
      if (!stat.isFile() || !stat.size || stat.size > MAX_FILE_BYTES) return false;
      fs.accessSync(file, fs.constants.R_OK);
      const db = new sqlite.DatabaseSync(file, { readOnly: true });
      try {
        db.exec("PRAGMA trusted_schema = OFF");
        const rows = db.prepare(`
          SELECT key, value FROM ItemTable
          WHERE key COLLATE NOCASE IN (?, ?, ?, ?) AND length(CAST(value AS BLOB)) <= ?
        `).all(...XINGCHI_AUTH_KEYS, XINGCHI_REFRESH_KEY, MAX_FILE_BYTES) as Array<{
          key?: unknown;
          value?: unknown;
        }>;
        const decodeSafariValue = (val: unknown): string | null => {
          if (typeof val === "string") return val;
          if (ArrayBuffer.isView(val)) {
            return Buffer.from(val.buffer, val.byteOffset, val.byteLength).toString("utf16le");
          }
          return null;
        };
        let safariRefreshToken: string | null = null;
        for (const row of rows) {
          if (String(row.key || "").trim().toLowerCase() !== XINGCHI_REFRESH_KEY) continue;
          const text = decodeSafariValue(row.value);
          if (!text) continue;
          safariRefreshToken = cleanStorageScalar(text);
          if (safariRefreshToken) break;
        }
        for (const row of rows) {
          if (String(row.key || "").trim().toLowerCase() === XINGCHI_REFRESH_KEY) continue;
          const text = decodeSafariValue(row.value);
          if (!text) continue;
          collectJwtsFromText(
            text,
            stat.mtimeMs,
            true,
            { browser: "Safari", profile },
            null,
            out,
            safariRefreshToken,
          );
        }
        scannedDirs += 1;
        return true;
      } finally {
        db.close();
      }
    } catch (error) {
      handleReadError(error);
      return false;
    }
  };

  const scanProfile = (originRoot: string, legacyRoot: string, profile: string) => {
    try {
      const salt = fs.readFileSync(path.join(originRoot, "salt"));
      if (salt.length === 8) {
        // WebKit hashes the top and client origins separately. First-party storage uses the same hash twice
        const hash = createHash("sha256").update(`https://${host}`).update(salt).digest("base64url");
        if (scanDatabase(path.join(originRoot, hash, hash, "LocalStorage", "localstorage.sqlite3"), profile)) return;
      }
    } catch (error) {
      handleReadError(error);
    }
    scanDatabase(path.join(legacyRoot, "LocalStorage", `https_${host}_0.localstorage`), profile);
  };

  const library = path.join(os.homedir(), "Library");
  const safariWebKit = path.join(library, "Containers", "com.apple.Safari", "Data", "Library", "WebKit");
  const websiteData = path.join(safariWebKit, "WebsiteData");
  const legacyWebsiteData = path.join(library, "WebKit", "WebsiteData");
  scanProfile(path.join(websiteData, "Default"), websiteData, "Default");
  scanProfile(path.join(legacyWebsiteData, "Default"), legacyWebsiteData, "Default");

  const profileRoot = path.join(safariWebKit, "WebsiteDataStore");
  try {
    for (const entry of fs.readdirSync(profileRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(entry.name)) continue;
      const root = path.join(profileRoot, entry.name);
      scanProfile(path.join(root, "Origins"), root, `Profile ${entry.name.slice(0, 8)}`);
    }
  } catch (error) {
    handleReadError(error);
  }

  return { scannedDirs, ...(warning ? { warning } : {}) };
}

export interface StorageScanResult {
  token?: string;
  scannedDirs: number;
  message?: string;
}

export interface MultiStorageScanResult {
  tokens: BrowserTokenCandidate[];
  scannedDirs: number;
  message?: string;
  warning?: string;
}

function compareCandidates(now: number, a: BrowserTokenCandidate, b: BrowserTokenCandidate): number {
  const aUnexpired = a.expiry !== null && a.expiry > now;
  const bUnexpired = b.expiry !== null && b.expiry > now;
  return (
    Number(bUnexpired) - Number(aUnexpired) ||
    Number(b.isAuthKey) - Number(a.isAuthKey) ||
    Number(Boolean(b.refreshToken)) - Number(Boolean(a.refreshToken)) ||
    (b.expiry ?? 0) - (a.expiry ?? 0) ||
    b.mtimeMs - a.mtimeMs
  );
}

const COOKIE_LINK_PROVIDERS: Record<"u1s1" | "u1s1-cn", { host: string; label: string }> = {
  u1s1: { host: "u1s1.dev", label: "u1s1" },
  "u1s1-cn": { host: "u1s1app.com", label: "u1s1 CN" },
};

function findCookieProviderSessions(
  provider: "u1s1" | "u1s1-cn",
  now: number,
): MultiStorageScanResult {
  const { host, label } = COOKIE_LINK_PROVIDERS[provider];
  const scan = scanBrowserCookies("u1s1_session", host, { now });

  if (scan.cookies.length === 0) {
    let message: string;
    if (scan.hasKeychainDenied) {
      message = "无法读取 macOS 钥匙串中的浏览器加密密钥，请允许访问钥匙串，或在更多菜单中使用「粘贴会话」";
    } else if (scan.hasAppBound) {
      message = "当前浏览器启用了 App-Bound Cookie 加密，无法直接读取，请在更多菜单中使用「粘贴会话」";
    } else if (scan.allExpired) {
      message = `浏览器里找到的 ${label} 登录会话已过期，请在浏览器里重新登录 ${host}`;
    } else if (scan.warning && scan.scannedStores === 0) {
      message = scan.warning;
    } else if (scan.scannedStores === 0) {
      message = "没有找到 Chrome / Edge / Brave / Safari 的本地存储目录";
    } else {
      message = `浏览器里没有找到 ${label} 的登录会话，请先在浏览器里登录 ${host}（也可通过更多菜单「粘贴会话」）`;
    }

    return {
      tokens: [],
      scannedDirs: scan.scannedStores,
      message,
      ...(scan.warning ? { warning: scan.warning } : {}),
    };
  }

  const tokens: BrowserTokenCandidate[] = scan.cookies.map((cookie) => ({
    token: cookie.value,
    expiry: cookie.expiry,
    mtimeMs: cookie.lastAccessMs,
    isAuthKey: true,
    browser: cookie.browser,
    profile: cookie.profile,
    claims: jwtClaims(cookie.value),
  }));

  return {
    tokens,
    scannedDirs: scan.scannedStores,
    ...(scan.warning ? { warning: scan.warning } : {}),
  };
}

/**
 * Scan local browser storage for dashboard sessions belonging to the requested provider
 *
 * @param provider target provider id ("xingchiapi" | "openminds" | "funtoken-api" | "u1s1" | "u1s1-cn")
 * @param now current epoch seconds (injectable for tests)
 * @param dirs optional override that scans only the specified Chromium directories
 * @return deduplicated candidate sessions and scanned directory count
 */
export function findBrowserSessions(
  provider: BrowserLinkProviderId = "xingchiapi",
  now = Math.floor(Date.now() / 1000),
  dirs?: string[],
): MultiStorageScanResult {
  if (provider === "u1s1" || provider === "u1s1-cn") {
    return findCookieProviderSessions(provider, now);
  }

  const spec = PROVIDER_STORE_SPECS[provider];
  if (!spec) {
    return { tokens: [], scannedDirs: 0, message: `Provider ${provider} is not supported` };
  }

  let scanned = 0;
  const candidates: BrowserTokenCandidate[] = [];

  for (const dir of dirs ?? localStoreDirs()) {
    if (scanStoreDirectory(dir, spec, candidates)) scanned += 1;
  }

  let warning: string | undefined;
  if (
    dirs === undefined &&
    (provider === "xingchiapi" || provider === "openminds") &&
    process.platform === "darwin"
  ) {
    const safari = scanSafariSub2ApiStores(spec.originHint, candidates);
    scanned += safari.scannedDirs;
    warning = safari.warning;
  }

  if (scanned === 0) {
    return { tokens: [], scannedDirs: 0, message: warning || spec.missingDirMessage };
  }

  // Require an explicit finite `exp` claim or, for rotating-session providers, a refresh token
  const usable = candidates.filter(
    (c) =>
      c.expiry !== null &&
      (c.expiry > now || (spec.allowRefreshWithoutAccessExpiry && Boolean(c.refreshToken))),
  );
  if (usable.length === 0) {
    return {
      tokens: [],
      scannedDirs: scanned,
      message: warning || (candidates.length ? spec.expiredMessage : spec.missingCredentialMessage),
    };
  }

  usable.sort((a, b) => compareCandidates(now, a, b));
  const seenTokens = new Set<string>();
  const uniqueTokens: BrowserTokenCandidate[] = [];
  for (const candidate of usable) {
    if (seenTokens.has(candidate.token)) continue;
    seenTokens.add(candidate.token);
    uniqueTokens.push(candidate);
  }
  return { tokens: uniqueTokens, scannedDirs: scanned, ...(warning ? { warning } : {}) };
}

/**
 * Collect all unexpired dashboard tokens across browser profiles for XingchiAPI
 *
 * @param now current epoch seconds (injectable for tests)
 * @param dirs optional override that scans only the specified Chromium directories
 * @return deduplicated candidate tokens and scanned directory count
 */
export function findDashboardTokens(
  now = Math.floor(Date.now() / 1000),
  dirs?: string[],
): MultiStorageScanResult {
  return findBrowserSessions("xingchiapi", now, dirs);
}

/**
 * Find the freshest unexpired dashboard token for XingchiAPI
 *
 * @param now current epoch seconds (injectable for tests)
 * @param dirs optional override that scans only the specified Chromium directories
 * @return the token, or a message explaining what was missing
 */
export function findDashboardToken(
  now = Math.floor(Date.now() / 1000),
  dirs?: string[],
): StorageScanResult {
  const result = findBrowserSessions("xingchiapi", now, dirs);
  return result.tokens.length > 0
    ? { token: result.tokens[0].token, scannedDirs: result.scannedDirs }
    : { scannedDirs: result.scannedDirs, message: result.message };
}
