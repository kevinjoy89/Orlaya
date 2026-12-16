/**
 * Decompression of an upstream frame must be bounded.
 *
 * A Cursor frame is attacker-influenced (a compromised or MITM'd upstream can
 * answer with anything). gzip expands roughly 1000:1, so without a cap one
 * small frame turns into hundreds of megabytes of synchronous allocation on
 * the event loop.
 */
import { describe, it, expect } from "vitest";
import zlib from "node:zlib";

const CAP_BYTES = 32 * 1024 * 1024;

function frameWith(flags: number, payload: Buffer) {
  const head = Buffer.alloc(5);
  head[0] = flags;
  head.writeUInt32BE(payload.length, 1);
  return Buffer.concat([head, payload]);
}

describe("parseConnectRPCFrame decompression cap", () => {
  it("refuses a frame that would expand past the cap", async () => {
    const { parseConnectRPCFrame } = await import("engine/utils/cursorProtobuf.js");
    const expanded = Buffer.alloc(CAP_BYTES + 8 * 1024 * 1024, 0x41);
    const compressed = zlib.gzipSync(expanded);
    // Sanity: the bomb is small on the wire and huge once expanded.
    expect(compressed.length).toBeLessThan(1024 * 1024);
    expect(expanded.length).toBeGreaterThan(CAP_BYTES);

    const parsed = parseConnectRPCFrame(frameWith(0x01, compressed));

    expect(parsed).not.toBeNull();
    // Decompression was refused, so the payload stays the compressed bytes
    // instead of becoming a CAP_BYTES+ buffer.
    expect(parsed.payload.length).toBe(compressed.length);
  });

  it("still decompresses a frame that fits under the cap", async () => {
    const { parseConnectRPCFrame } = await import("engine/utils/cursorProtobuf.js");
    const original = Buffer.from(JSON.stringify({ ok: true, text: "hello" }));
    const compressed = zlib.gzipSync(original);

    const parsed = parseConnectRPCFrame(frameWith(0x01, compressed));

    expect(parsed).not.toBeNull();
    expect(Buffer.from(parsed.payload).toString("utf8")).toBe(original.toString("utf8"));
  });
});
