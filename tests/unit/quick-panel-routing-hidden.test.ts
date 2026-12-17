import { describe, it, expect, vi } from "vitest";
import { createQuickPanelRoutingFeed } from "@/panel/pages/quick-panel/routingFeed";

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
  emitHidden() {
    this.dispatchEvent(new Event("orlaya:quick-panel-hidden"));
  }
}

class FakeEventSource {
  static instances: FakeEventSource[] = [];
  closed = false;
  onopen: ((event: any) => void) | null = null;
  onmessage: ((event: any) => void) | null = null;
  onerror: ((event: any) => void) | null = null;
  constructor(public url: string) {
    FakeEventSource.instances.push(this);
  }
  close() {
    this.closed = true;
  }
  emitMessage(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }
}

const snapshot = {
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
};

function setup() {
  FakeEventSource.instances = [];
  const documentTarget = new FakeDocument();
  const windowTarget = new FakeWindow();
  const fetchImpl = vi.fn(async () => ({ ok: true, status: 200, json: async () => snapshot }));
  const feed = createQuickPanelRoutingFeed({
    document: documentTarget as any,
    windowTarget: windowTarget as any,
    createEventSource: (url: string) => new FakeEventSource(url) as any,
    fetchImpl: fetchImpl as any,
    now: () => 1000,
  });
  return { feed, documentTarget, windowTarget, fetchImpl };
}

describe("routing feed hidden lifecycle", () => {
  it("closes the stream when the shell reports the panel was hidden", () => {
    const { feed, windowTarget } = setup();
    feed.attach();
    expect(FakeEventSource.instances).toHaveLength(1);
    windowTarget.emitHidden();
    expect(FakeEventSource.instances[0].closed).toBe(true);
    expect(feed.getState().status).toBe("idle");
  });

  it("opens at most one stream after being shown twice", () => {
    const { feed, windowTarget, documentTarget } = setup();
    feed.attach();
    documentTarget.setVisible("hidden");
    expect(FakeEventSource.instances[0].closed).toBe(true);
    documentTarget.setVisible("visible");
    windowTarget.emitShown();
    windowTarget.emitShown();
    expect(FakeEventSource.instances.filter((source) => !source.closed)).toHaveLength(1);
  });

  it("keeps the last snapshot while reconnecting instead of blanking the page", () => {
    const { feed, documentTarget } = setup();
    feed.attach();
    FakeEventSource.instances[0].emitMessage(snapshot);
    expect(feed.getState().snapshot).not.toBeNull();
    documentTarget.setVisible("hidden");
    expect(feed.getState().snapshot).not.toBeNull();
    documentTarget.setVisible("visible");
    expect(feed.getState().snapshot).not.toBeNull();
    expect(FakeEventSource.instances).toHaveLength(2);
  });
});
