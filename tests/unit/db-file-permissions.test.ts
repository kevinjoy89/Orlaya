import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// The SQLite database stores every provider credential in plaintext, so it
// must not be readable by other accounts on the machine. The sibling secret
// files were already created with 0600; the database inherited the umask.
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "orlaya-db-perm-"));
process.env.DATA_DIR = tmpRoot;

const { ensureDirs, hardenDbPermissions, DATA_FILE, DB_DIR, BACKUPS_DIR } = await import(
  "../../src/lib/db/paths.js"
);

function modeOf(target: string): string {
  return (fs.statSync(target).mode & 0o777).toString(8);
}

afterAll(() => {
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch {
    // best effort cleanup
  }
});

describe("database file permissions", () => {
  beforeAll(() => {
    ensureDirs();
  });

  it("creates the data directories owner-only", () => {
    expect(modeOf(DB_DIR)).toBe("700");
    expect(modeOf(BACKUPS_DIR)).toBe("700");
  });

  it("tightens an already world-readable database file", () => {
    fs.writeFileSync(DATA_FILE, "sqlite-placeholder");
    fs.chmodSync(DATA_FILE, 0o644);
    expect(modeOf(DATA_FILE)).toBe("644");

    hardenDbPermissions();

    expect(modeOf(DATA_FILE)).toBe("600");
  });

  it("tightens the write-ahead log and shared-memory sidecars", () => {
    fs.writeFileSync(`${DATA_FILE}-wal`, "wal");
    fs.writeFileSync(`${DATA_FILE}-shm`, "shm");
    fs.chmodSync(`${DATA_FILE}-wal`, 0o644);
    fs.chmodSync(`${DATA_FILE}-shm`, 0o644);

    hardenDbPermissions();

    expect(modeOf(`${DATA_FILE}-wal`)).toBe("600");
    expect(modeOf(`${DATA_FILE}-shm`)).toBe("600");
  });
});
