import { describe, expect, it } from "vitest";
import {
  WATCH_SNAPSHOT_KEY,
  readWatchSnapshot,
  writeWatchSnapshot,
  type WatchSnapshotEntry,
} from "@/panel/pages/quick-panel/watchlist/snapshot";

function memoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
    removeItem: (key: string) => {
      map.delete(key);
    },
  };
}

const entry: WatchSnapshotEntry = {
  id: "conn-1",
  enabled: true,
  quotaCapable: true,
  source: "provider",
  worstPercent: 42,
  level: "normal",
  providerLabel: "Claude",
  accountLabel: "work@example.org",
  windowName: "Weekly",
  windowResetAt: "2026-12-20T00:00:00.000Z",
};

describe("watch snapshot", () => {
  it("round-trips the reminder inputs the overview needs", () => {
    const storage = memoryStorage();
    writeWatchSnapshot([entry], storage);
    expect(readWatchSnapshot(storage)).toEqual([entry]);
  });

  it("normalizes missing window fields from older snapshots to null", () => {
    const storage = memoryStorage();
    storage.setItem(WATCH_SNAPSHOT_KEY, JSON.stringify([
      {
        id: "legacy",
        enabled: true,
        quotaCapable: true,
        source: "provider",
        worstPercent: 42,
        level: "normal",
        providerLabel: "Claude",
        accountLabel: null,
      },
    ]));
    expect(readWatchSnapshot(storage)).toEqual([
      {
        id: "legacy",
        enabled: true,
        quotaCapable: true,
        source: "provider",
        worstPercent: 42,
        level: "normal",
        providerLabel: "Claude",
        accountLabel: null,
        windowName: null,
        windowResetAt: null,
      },
    ]);
  });

  it("normalizes invalid window fields to null and keeps valid ones", () => {
    const storage = memoryStorage();
    storage.setItem(WATCH_SNAPSHOT_KEY, JSON.stringify([
      {
        ...entry,
        id: "invalid-name",
        windowName: 42,
        windowResetAt: "not-a-date",
      },
      {
        ...entry,
        id: "blank-name",
        windowName: "   ",
        windowResetAt: 123,
      },
      {
        ...entry,
        id: "valid",
        windowName: " Weekly ",
        windowResetAt: "2026-12-20T00:00:00.000Z",
      },
    ]));
    const result = readWatchSnapshot(storage);
    expect(result.map((item) => [item.id, item.windowName, item.windowResetAt])).toEqual([
      ["invalid-name", null, null],
      ["blank-name", null, null],
      ["valid", "Weekly", "2026-12-20T00:00:00.000Z"],
    ]);
  });

  it("normalizes invalid window fields before writing them", () => {
    const storage = memoryStorage();
    writeWatchSnapshot(
      [{ ...entry, windowName: 42 as unknown as string, windowResetAt: "not-a-date" }],
      storage,
    );
    expect(readWatchSnapshot(storage)[0]).toMatchObject({
      windowName: null,
      windowResetAt: null,
    });
  });

  it("returns an empty snapshot when nothing was stored", () => {
    expect(readWatchSnapshot(memoryStorage())).toEqual([]);
  });

  it("drops malformed entries instead of trusting them", () => {
    const storage = memoryStorage();
    storage.setItem(WATCH_SNAPSHOT_KEY, JSON.stringify([
      entry,
      { id: "", worstPercent: 10 },
      { id: "x", enabled: "yes", quotaCapable: true, source: "provider", worstPercent: 5, level: "normal", providerLabel: "P", accountLabel: null },
      { id: "y", enabled: true, quotaCapable: true, source: "provider", worstPercent: "5", level: "normal", providerLabel: "P", accountLabel: null },
      { id: "z", enabled: true, quotaCapable: true, source: "provider", worstPercent: null, level: "unknown", providerLabel: "P", accountLabel: null },
    ]));
    expect(readWatchSnapshot(storage).map((item) => item.id)).toEqual(["conn-1", "z"]);
  });

  it("returns an empty snapshot for unparsable storage", () => {
    const storage = memoryStorage();
    storage.setItem(WATCH_SNAPSHOT_KEY, "{not json");
    expect(readWatchSnapshot(storage)).toEqual([]);
  });

  it("survives storage that throws", () => {
    const broken = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
      removeItem: () => {},
    };
    expect(readWatchSnapshot(broken)).toEqual([]);
    expect(() => writeWatchSnapshot([entry], broken)).not.toThrow();
  });
});
