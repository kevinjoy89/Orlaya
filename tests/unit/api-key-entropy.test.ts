import { describe, it, expect, vi, afterEach } from "vitest";
import { generateApiKeyWithMachine, parseApiKey, verifyApiKeyCrc } from "../../src/shared/utils/apiKey.js";

// The machine id and the checksum of a gateway key are derivable — the checksum
// from the default API_KEY_SECRET — so the keyId is the only part a forger has
// to guess. It used to be six Math.random() characters, about 2^31 values,
// tried at thousands per second with nothing throttling /v1

const MACHINE_ID = "0123456789abcdef";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("gateway API key generation", () => {
  it("does not draw the key material from Math.random", () => {
    vi.spyOn(Math, "random").mockReturnValue(0);

    const first = generateApiKeyWithMachine(MACHINE_ID).key;
    const second = generateApiKeyWithMachine(MACHINE_ID).key;

    expect(first).not.toBe(second);
    expect(first).not.toContain("-aaaaaa-");
  });

  it("gives the keyId at least 128 bits", () => {
    const { key } = generateApiKeyWithMachine(MACHINE_ID);

    expect(key).toMatch(new RegExp(`^sk-${MACHINE_ID}-[0-9a-f]{32}-[0-9a-f]{8}$`));
  });

  it("keeps the format parseApiKey and the checksum expect", () => {
    const { key, keyId } = generateApiKeyWithMachine(MACHINE_ID);

    expect(parseApiKey(key)).toEqual({ machineId: MACHINE_ID, keyId, isNewFormat: true });
    expect(verifyApiKeyCrc(key)).toBe(true);
  });

  it("issues distinct keys", () => {
    const issued = new Set(Array.from({ length: 1000 }, () => generateApiKeyWithMachine(MACHINE_ID).key));

    expect(issued.size).toBe(1000);
  });
});
