import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const checker = fileURLToPath(new URL("../../tools/check-new-comments.mjs", import.meta.url));

/**
 * Run the real checker in an isolated working directory
 * @param cwd Repository under test
 * @param args Command line arguments
 * @returns Captured output and exit status
 */
function check(cwd: string, ...args: string[]) {
  return spawnSync(process.execPath, [checker, ...args], { cwd, encoding: "utf8" });
}

it("rejects missing revisions, malformed ranges and unexpected arguments", () => {
  for (const args of [["--range"], ["--range", "..HEAD"], ["--range", "HEAD.."],
    ["--range", "missing-base-for-test..HEAD"], ["--range", "0..HEAD"], ["--ragne"]]) {
    expect(check(process.cwd(), ...args).status, args.join(" ")).toBe(2);
  }
});

it("checks valid two-dot and merge-base ranges", () => {
  for (const range of ["HEAD..HEAD", "HEAD...HEAD"]) {
    expect(check(process.cwd(), "--range", range).status).toBe(0);
  }
});

it("fails outside Git and distinguishes staged comments from data", () => {
  const dir = mkdtempSync(join(tmpdir(), "orlaya-comments-"));
  try {
    expect(check(dir).status).toBe(2);
    expect(spawnSync("git", ["init", "-q"], { cwd: dir }).status).toBe(0);
    for (const [source, status] of [
      ['const title = "标题"; // English', 0],
      ["/" + "/ 中文", 1],
    ] as const) {
      writeFileSync(join(dir, "sample.ts"), source);
      expect(spawnSync("git", ["add", "sample.ts"], { cwd: dir }).status).toBe(0);
      const result = check(dir);
      expect(result.status).toBe(status);
      if (status) expect(result.stderr).toContain("sample.ts:1");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
