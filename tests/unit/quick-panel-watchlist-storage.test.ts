import { describe, expect, it, vi } from "vitest";
import {
  WATCHLIST_SETTINGS_KEY,
  readWatchlist,
  writeWatchlist,
} from "@/panel/pages/quick-panel/watchlist/storage";

function jsonResponse(body: unknown, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response;
}

describe("watchlist storage", () => {
  it("reads the persisted stars from the shared gateway settings", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ [WATCHLIST_SETTINGS_KEY]: ["conn-1"] }));
    await expect(readWatchlist(fetchImpl as unknown as typeof fetch)).resolves.toEqual(["conn-1"]);
    expect(fetchImpl).toHaveBeenCalledWith(
      "/api/quick-panel/quota?preferences=1",
      expect.objectContaining({ credentials: "same-origin" }),
    );
  });

  it("distinguishes a failed read from an explicitly empty watchlist", async () => {
    const failing = vi.fn(async () => jsonResponse({ error: "boom" }, 500));
    await expect(readWatchlist(failing as unknown as typeof fetch)).rejects.toThrow();
    const throwing = vi.fn(async () => {
      throw new Error("offline");
    });
    await expect(readWatchlist(throwing as unknown as typeof fetch)).rejects.toThrow();
  });

  it("normalizes malformed stored values instead of trusting them", async () => {
    const fetchImpl = vi.fn(async () =>
      jsonResponse({ [WATCHLIST_SETTINGS_KEY]: ["a", "a", "", 7, null, " b "] }),
    );
    await expect(readWatchlist(fetchImpl as unknown as typeof fetch)).resolves.toEqual(["a", "b"]);
  });

  it("writes stars through PATCH and reports success", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ [WATCHLIST_SETTINGS_KEY]: ["conn-2"] }));
    const result = await writeWatchlist(["conn-2"], fetchImpl as unknown as typeof fetch);
    expect(result).toEqual({ ok: true, stars: ["conn-2"] });
    const [, init] = (fetchImpl as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(init.method).toBe("PATCH");
    expect(JSON.parse(init.body)).toEqual({ [WATCHLIST_SETTINGS_KEY]: ["conn-2"] });
  });

  it("reports failure without inventing a new star list", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ error: "bad" }, 400));
    const result = await writeWatchlist(["conn-2"], fetchImpl as unknown as typeof fetch);
    expect(result.ok).toBe(false);
    expect(result.stars).toEqual(["conn-2"]);
  });
});
