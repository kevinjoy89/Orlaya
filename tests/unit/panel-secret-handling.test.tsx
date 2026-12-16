import { describe, it, expect, vi } from "vitest";

import { copyExampleCommand } from "@/shared/services/exampleCommand";

const SECRET = "sk-orlaya-machine-abcdef012345-crc12345";
const MASKED = "sk-or****2345";

describe("example card copy", () => {
  it("copies a command built from the fetched secret", async () => {
    const copied: string[] = [];
    const ensure = vi.fn().mockResolvedValue(SECRET);

    await copyExampleCommand({
      build: (key) => `curl -H "Authorization: Bearer ${key}"`,
      ensure,
      copy: (text) => copied.push(text),
      fallback: MASKED,
    });

    expect(ensure).toHaveBeenCalledTimes(1);
    expect(copied).toEqual([`curl -H "Authorization: Bearer ${SECRET}"`]);
    // The masked form must never end up on the clipboard.
    expect(copied[0]).not.toContain("*");
  });

  it("falls back to the preview when no secret could be fetched", async () => {
    const copied: string[] = [];

    await copyExampleCommand({
      build: (key) => `Bearer ${key}`,
      ensure: async () => "",
      copy: (text) => copied.push(text),
      fallback: MASKED,
    });

    expect(copied).toEqual([`Bearer ${MASKED}`]);
  });
});
