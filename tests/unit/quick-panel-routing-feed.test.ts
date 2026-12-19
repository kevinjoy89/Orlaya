import { describe, it, expect, vi, beforeEach } from "vitest";

class FakeDocument extends EventTarget {
  visibilityState: "visible" | "hidden" = "visible";
  setVisible(next: "visible" | "hidden") {
    this.visibilityState = next;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

class FakeWindow extends EventTarget {
  emitShown() {
    this.dispatchEvent(new Event("orlaya:quick-panel-shown"));
  }
}

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  url: string;
  closed = false;
  onopen: ((event: any) => void) | null = null;
  onmessage: ((event: any) => void) | null = null;
  onerror: ((event: any) => void) | null = null;

  constructor(url: string) {
    this.url = url;
    FakeEventSource.instances.push(this);
  }

  close() {
    this.closed = true;
  }

  emitOpen() {
    this.onopen?.({});
  }

  emitMessage(payload: unknown) {
    const data = typeof payload === "string" ? payload : JSON.stringify(payload);
    this.onmessage?.({ data });
  }

  emitError() {
    this.onerror?.({});
  }
}

let QuickPanelRoutingFeed: any;
let createQuickPanelRoutingFeed: any;
let isRoutingSnapshot: any;
let sourceSnapshot: any;

function snapshot(overrides: Record<string, any> = {}) {
  return {
    gateway: { port: 20129, apiBaseUrl: "http://127.0.0.1:20129/v1" },
    observedAt: "2026-12-17T04:00:00.000Z",
    inFlight: { total: 0, requests: [] },
    period: {
      period: "day",
      mode: "calendar",
      startMs: 1,
      endMs: 2,
      successCount: 9,
      failureCount: 1,
      totalCount: 10,
      successRate: 0.9,
    },
    recent: [],
    ...overrides,
  };
}

function flush() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function makeFeed(options: { fetchImpl?: any } = {}) {
  const doc = new FakeDocument();
  const win = new FakeWindow();
  const fetchImpl = options.fetchImpl ?? vi.fn();
  const feed = createQuickPanelRoutingFeed({
    fetchImpl,
    createEventSource: (url: string) => new FakeEventSource(url),
    document: doc,
    windowTarget: win,
    now: () => 1_700_000_000_000,
  });
  return { feed, doc, win, fetchImpl };
}

beforeEach(async () => {
  FakeEventSource.instances = [];
  const shared = await import("@/shared/quickPanel/routing");
  isRoutingSnapshot = shared.isRoutingSnapshot;
  const feedModule = await import("@/panel/pages/quick-panel/routingFeed");
  QuickPanelRoutingFeed = feedModule.QuickPanelRoutingFeed;
  createQuickPanelRoutingFeed = feedModule.createQuickPanelRoutingFeed;
  sourceSnapshot = snapshot();
});

describe("quick panel routing feed subscription lifecycle", () => {
  it("opens exactly one stream while visible even when attach and shown events repeat", () => {
    const { feed, win } = makeFeed();
    feed.attach();
    feed.attach();
    win.emitShown();
    win.emitShown();
    expect(FakeEventSource.instances).toHaveLength(1);
    expect(FakeEventSource.instances[0].url).toBe("/api/quick-panel/routing/stream");
    expect(feed.getState().status).toBe("connecting");

    FakeEventSource.instances[0].emitOpen();
    expect(feed.getState().status).toBe("live");
    FakeEventSource.instances[0].emitMessage(sourceSnapshot);
    expect(feed.getState().snapshot).toEqual(sourceSnapshot);
    expect(feed.getState().updatedAt).toBe(1_700_000_000_000);
    feed.detach();
  });

  it("disconnects when hidden and resubscribes once without duplicates when visible again", () => {
    const { feed, doc, win } = makeFeed();
    feed.attach();
    const first = FakeEventSource.instances[0];
    first.emitMessage(sourceSnapshot);
    expect(feed.getState().status).toBe("live");

    doc.setVisible("hidden");
    expect(first.closed).toBe(true);
    expect(feed.getState().status).toBe("idle");
    // The stream must stay closed while hidden even if the shell reports a show.
    win.emitShown();
    expect(FakeEventSource.instances).toHaveLength(1);

    doc.setVisible("visible");
    doc.setVisible("visible");
    win.emitShown();
    expect(FakeEventSource.instances).toHaveLength(2);
    expect(FakeEventSource.instances.filter((s) => !s.closed)).toHaveLength(1);
    const second = FakeEventSource.instances[1];
    second.emitMessage(snapshot({ observedAt: "2026-12-17T04:05:00.000Z" }));
    expect(feed.getState().status).toBe("live");
    expect(feed.getState().snapshot.observedAt).toBe("2026-12-17T04:05:00.000Z");
    feed.detach();
  });

  it("ignores malformed stream payloads without dropping the last snapshot", () => {
    const { feed } = makeFeed();
    feed.attach();
    const source = FakeEventSource.instances[0];
    source.emitMessage(sourceSnapshot);
    source.emitMessage("{not-json");
    source.emitMessage(JSON.stringify({ gateway: { port: "wrong" } }));
    expect(feed.getState().snapshot).toEqual(sourceSnapshot);
    expect(feed.getState().status).toBe("live");
    feed.detach();
  });

  it("closes the stream and clears visible data when the session has expired", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 401, json: async () => ({ error: "Unauthorized" }) }));
    const { feed, win } = makeFeed({ fetchImpl });
    feed.attach();
    const source = FakeEventSource.instances[0];
    source.emitMessage(sourceSnapshot);
    source.emitError();
    await flush();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as any[];
    expect(url).toBe("/api/quick-panel/routing/summary");
    expect(init.cache).toBe("no-store");
    expect(init.credentials).toBe("same-origin");
    expect(feed.getState()).toMatchObject({ status: "locked", snapshot: null });
    expect(source.closed).toBe(true);
    // A locked panel never reopens its subscription from a shell show event.
    win.emitShown();
    expect(FakeEventSource.instances).toHaveLength(1);
    feed.detach();
  });

  it("keeps the last snapshot while reconnecting and returns to live after the stream recovers", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError("fetch failed");
    });
    const { feed } = makeFeed({ fetchImpl });
    feed.attach();
    const source = FakeEventSource.instances[0];
    source.emitMessage(sourceSnapshot);
    source.emitError();
    await flush();
    expect(feed.getState().status).toBe("reconnecting");
    expect(feed.getState().snapshot).toEqual(sourceSnapshot);

    const recovered = snapshot({ observedAt: "2026-12-17T04:06:00.000Z" });
    source.emitMessage(recovered);
    expect(feed.getState()).toMatchObject({ status: "live", snapshot: recovered });

    // A stream that fails before its first snapshot reports offline, then recovers.
    FakeEventSource.instances = [];
    const second = makeFeed({ fetchImpl });
    second.feed.attach();
    const fresh = FakeEventSource.instances[0];
    fresh.emitError();
    await flush();
    expect(second.feed.getState()).toMatchObject({ status: "offline", snapshot: null });
    fresh.emitMessage(sourceSnapshot);
    expect(second.feed.getState().status).toBe("live");
    second.feed.detach();
    feed.detach();
  });

  it("manual refresh fetches a fresh snapshot and a 401 clears data and closes the stream", async () => {
    let nextResult: any = { ok: true, status: 200, json: async () => snapshot({ observedAt: "refreshed" }) };
    const fetchImpl = vi.fn(async () => nextResult);
    const { feed } = makeFeed({ fetchImpl });
    feed.attach();
    const source = FakeEventSource.instances[0];
    source.emitMessage(sourceSnapshot);
    await feed.refresh();
    expect(feed.getState().snapshot.observedAt).toBe("refreshed");

    nextResult = { ok: false, status: 401, json: async () => ({ error: "Unauthorized" }) };
    await feed.refresh();
    expect(feed.getState()).toMatchObject({ status: "locked", snapshot: null });
    expect(source.closed).toBe(true);
    feed.detach();
  });

  it("coalesces concurrent manual refreshes into one summary request", async () => {
    const pending = Promise.withResolvers<any>();
    const fetchImpl = vi.fn(() => pending.promise);
    const { feed } = makeFeed({ fetchImpl });
    feed.attach();

    const first = feed.refresh();
    const second = feed.refresh();
    expect(fetchImpl).toHaveBeenCalledTimes(1);

    pending.resolve({ ok: true, status: 200, json: async () => snapshot({ observedAt: "coalesced" }) });
    await Promise.all([first, second]);
    expect(feed.getState().snapshot.observedAt).toBe("coalesced");
    feed.detach();
  });

  it("aborts an error probe when the panel is hidden", async () => {
    const pending = Promise.withResolvers<any>();
    const fetchImpl = vi.fn((_url: string, init: RequestInit) => {
      expect(init.signal).toBeDefined();
      return pending.promise;
    });
    const { feed, win } = makeFeed({ fetchImpl });
    feed.attach();
    const source = FakeEventSource.instances[0];
    source.emitError();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const signal = fetchImpl.mock.calls[0][1].signal as AbortSignal;

    win.dispatchEvent(new Event("orlaya:quick-panel-hidden"));
    expect(signal.aborted).toBe(true);
    pending.resolve({ ok: true, status: 200, json: async () => snapshot({ observedAt: "late" }) });
    await flush();
    expect(feed.getState()).toMatchObject({ status: "idle", snapshot: null });
    feed.detach();
  });

  it("treats a 403 summary answer as unauthorized and a network failure as offline when empty", async () => {
    const fetchImpl = vi.fn(async () => ({ ok: false, status: 403, json: async () => ({ error: "Forbidden" }) }));
    const { feed } = makeFeed({ fetchImpl });
    feed.attach();
    FakeEventSource.instances[0].emitError();
    await flush();
    expect(feed.getState()).toMatchObject({ status: "locked", snapshot: null });
    feed.detach();

    FakeEventSource.instances = [];
    const offline = makeFeed({ fetchImpl: vi.fn(async () => { throw new TypeError("fetch failed"); }) });
    offline.feed.attach();
    FakeEventSource.instances[0].emitError();
    await flush();
    expect(offline.feed.getState()).toMatchObject({ status: "offline", snapshot: null });
    offline.feed.detach();
  });

  it("detach closes the stream and removes visibility and shown listeners", () => {
    const { feed, doc, win } = makeFeed();
    feed.attach();
    const source = FakeEventSource.instances[0];
    feed.detach();
    expect(source.closed).toBe(true);
    expect(feed.getState().status).toBe("idle");
    doc.setVisible("hidden");
    doc.setVisible("visible");
    win.emitShown();
    expect(FakeEventSource.instances).toHaveLength(1);
  });
});

describe("routing snapshot validation", () => {
  it("accepts a complete snapshot and rejects invalid payloads", () => {
    expect(isRoutingSnapshot(snapshot())).toBe(true);
    expect(isRoutingSnapshot(null)).toBe(false);
    expect(isRoutingSnapshot({})).toBe(false);
    expect(isRoutingSnapshot({ ...snapshot(), gateway: { port: "20129", apiBaseUrl: "" } })).toBe(false);
    expect(isRoutingSnapshot({ ...snapshot(), period: null })).toBe(false);
    expect(isRoutingSnapshot({ ...snapshot(), inFlight: { total: "0", requests: [] } })).toBe(false);
    expect(isRoutingSnapshot({ ...snapshot(), recent: {} })).toBe(false);
  });
});
