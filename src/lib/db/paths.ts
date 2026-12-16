import path from "node:path";
import fs from "node:fs";
import { DATA_DIR } from "@/lib/dataDir.js";

export const DB_DIR = path.join(DATA_DIR, "db");
export const DATA_FILE = path.join(DB_DIR, "data.sqlite");
export const BACKUPS_DIR = path.join(DB_DIR, "backups");
export const LEGACY_FILES = {
  main: path.join(DATA_DIR, "db.json"),
  usage: path.join(DATA_DIR, "usage.json"),
  disabled: path.join(DATA_DIR, "disabledModels.json"),
  details: path.join(DATA_DIR, "request-details.json"),
};

// The database holds every provider credential in plaintext, so it must not be
// readable by other accounts on the machine. The sibling secret files
// (jwt-secret, machine-id) are already created with 0600; the database
// inherited the process umask instead, which left it world-readable.
const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

function chmodQuiet(target: string, mode: number) {
  try {
    fs.chmodSync(target, mode);
  } catch {
    // A read-only or foreign-owned path must not break startup; the caller
    // reports the state it can reach.
  }
}

export function ensureDirs() {
  for (const dir of [DATA_DIR, DB_DIR, BACKUPS_DIR]) {
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
    chmodQuiet(dir, DIR_MODE);
  }
}

/**
 * Restrict the database files to the owner.
 *
 * The SQLite file plus its write-ahead log and shared-memory sidecar carry the
 * same credentials as the main file, so all three are tightened together.
 */
export function hardenDbPermissions() {
  for (const file of [DATA_FILE, `${DATA_FILE}-wal`, `${DATA_FILE}-shm`, `${DATA_FILE}-journal`]) {
    if (fs.existsSync(file)) chmodQuiet(file, FILE_MODE);
  }
}
