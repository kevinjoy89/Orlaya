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
};

describe("watch snapshot", () => {
  it("round-trips the reminder inputs the overview needs", () => {
    const storage = memoryStorage();
    writeWatchSnapshot([entry], storage);
    expect(readWatchSnapshot(storage)).toEqual([entry]);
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
