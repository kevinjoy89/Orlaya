// Encrypted configuration export.
//
// The exported configuration carries every provider credential in plaintext
// (api keys, OAuth access/refresh tokens, client secrets). The file lands in
// the user's Downloads folder, which is routinely synced, backed up or shared,
// so it must not be readable by anyone who picks it up.
//
// The export is therefore encrypted with a passphrase: scrypt derives the key
// from it and AES-256-GCM both encrypts and authenticates, so a wrong
// passphrase or a tampered file is rejected instead of importing garbage.
//
// The envelope is plain JSON so the dashboard keeps downloading one .json
// file: a wrong pass phrase fails with a clear error rather than a parse
// failure on binary content.
import crypto from "node:crypto";

const ENVELOPE_VERSION = 1;
const KDF = "scrypt";
const CIPHER = "aes-256-gcm";
const SALT_BYTES = 16;
const IV_BYTES = 12;
const KEY_BYTES = 32;
const TAG_BYTES = 16;
const SCRYPT_PARAMS = { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const AAD_PREFIX = "orlaya-config:";

export interface ConfigEnvelope {
  /** Envelope format version. */
  orlayaConfig: number;
  kdf: string;
  cipher: string;
  salt: string;
  iv: string;
  tag: string;
  data: string;
}

/**
 * Derive the encryption key from a passphrase.
 *
 * The derivation runs asynchronously on the thread pool: a synchronous scrypt
 * would block the event loop for the whole gateway. The key derivation is the
 * expensive part of both encrypt and decrypt, and it happens before the
 * passphrase is known to be correct - so a stream of garbage envelopes would
 * otherwise stall every request the gateway serves.
 */
function deriveKey(passphrase: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    crypto.scrypt(passphrase, salt, KEY_BYTES, SCRYPT_PARAMS, (error, key) => {
      if (error) reject(error);
      else resolve(key);
    });
  });
}

/**
 * Encrypt an exported configuration payload.
 *
 * @param payload The configuration object produced by exportDb()
 * @param passphrase The secret the file is locked with
 * @returns The envelope to write to disk
 */
export async function encryptConfig(payload: unknown, passphrase: string): Promise<ConfigEnvelope> {
  if (!passphrase || typeof passphrase !== "string") {
    throw new Error("A passphrase is required to encrypt the configuration");
  }
  const salt = crypto.randomBytes(SALT_BYTES);
  const iv = crypto.randomBytes(IV_BYTES);
  const key = await deriveKey(passphrase, salt);
  const cipher = crypto.createCipheriv(CIPHER, key, iv);
  cipher.setAAD(Buffer.from(`${AAD_PREFIX}${ENVELOPE_VERSION}`));
  const plain = Buffer.from(JSON.stringify(payload), "utf8");
  const data = Buffer.concat([cipher.update(plain), cipher.final()]);
  return {
    orlayaConfig: ENVELOPE_VERSION,
    kdf: KDF,
    cipher: CIPHER,
    salt: salt.toString("base64"),
    iv: iv.toString("base64"),
    tag: cipher.getAuthTag().toString("base64"),
    data: data.toString("base64"),
  };
}

/**
 * Decrypt an envelope produced by encryptConfig().
 *
 * @param envelope The parsed envelope
 * @param passphrase The secret the file was locked with
 * @returns The configuration object
 */
export async function decryptConfig(envelope: any, passphrase: string): Promise<any> {
  if (!isConfigEnvelope(envelope)) {
    throw new Error("Not an Orlaya configuration envelope");
  }
  if (!passphrase || typeof passphrase !== "string") {
    throw new Error("A passphrase is required to decrypt the configuration");
  }
  const salt = Buffer.from(envelope.salt, "base64");
  const iv = Buffer.from(envelope.iv, "base64");
  const tag = Buffer.from(envelope.tag, "base64");
  // Shape check before the key derivation: a damaged or hostile envelope is
  // rejected without paying for the KDF.
  if (salt.length !== SALT_BYTES || iv.length !== IV_BYTES || tag.length !== TAG_BYTES) {
    throw new Error("Not an Orlaya configuration envelope");
  }
  const key = await deriveKey(passphrase, salt);
  const decipher = crypto.createDecipheriv(envelope.cipher, key, iv);
  decipher.setAAD(Buffer.from(`${AAD_PREFIX}${envelope.orlayaConfig}`));
  decipher.setAuthTag(tag);
  try {
    const plain = Buffer.concat([
      decipher.update(Buffer.from(envelope.data, "base64")),
      decipher.final(),
    ]);
    return JSON.parse(plain.toString("utf8"));
  } catch {
    // A wrong passphrase and a tampered file are indistinguishable here, and
    // both mean the same thing to the user: this file does not open.
    throw new Error("Wrong passphrase or damaged configuration file");
  }
}

/**
 * Whether a parsed file is an encrypted configuration envelope.
 *
 * @param value The parsed file content
 */
export function isConfigEnvelope(value: any): boolean {
  return Boolean(
    value &&
      typeof value === "object" &&
      value.orlayaConfig === ENVELOPE_VERSION &&
      typeof value.data === "string" &&
      typeof value.salt === "string" &&
      typeof value.iv === "string" &&
      typeof value.tag === "string"
  );
}
