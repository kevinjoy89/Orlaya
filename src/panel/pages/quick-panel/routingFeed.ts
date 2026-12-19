// Subscription controller for the quick panel routing feed.
//
// The routing page only subscribes while it is visible: hiding the window (or
// leaving the routing tab) closes the EventSource, and showing it again opens
// at most one new stream. Errors probe the JSON summary to tell a lost session
// (401/403 -> locked with all snapshot data cleared) from a transient network
// failure (keep the last snapshot and let EventSource reconnect).
import {
  QUICK_PANEL_ROUTING_STREAM_PATH,
  QUICK_PANEL_ROUTING_SUMMARY_PATH,
  isRoutingSnapshot,
  type QuickPanelRoutingSnapshot,
} from "@/shared/quickPanel/routing";

export type RoutingFeedStatus = "idle" | "connecting" | "live" | "reconnecting" | "offline" | "locked";

export interface RoutingFeedState {
  status: RoutingFeedStatus;
  snapshot: QuickPanelRoutingSnapshot | null;
  updatedAt: number | null;
}

export interface RoutingEventSource {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  close(): void;
}

type VisibilityDocument = Pick<Document, "visibilityState" | "addEventListener" | "removeEventListener">;
type ShownWindow = Pick<Window, "addEventListener" | "removeEventListener">;

export interface RoutingFeedEnvironment {
  fetchImpl?: typeof fetch;
  createEventSource?: (url: string) => RoutingEventSource;
  document?: VisibilityDocument;
  windowTarget?: ShownWindow;
  now?: () => number;
}

const SHOWN_EVENT = "orlaya:quick-panel-shown";
const HIDDEN_EVENT = "orlaya:quick-panel-hidden";

type FetchResult =
  | { kind: "snapshot"; snapshot: QuickPanelRoutingSnapshot }
  | { kind: "locked" }
  | { kind: "error" };

/**
 * Owns one routing EventSource and the resulting view state. Exposed as a
 * plain class so its subscription lifecycle can be tested without React.
 */
export class QuickPanelRoutingFeed {
  private state: RoutingFeedState = { status: "idle", snapshot: null, updatedAt: null };
  private listeners = new Set<() => void>();
  private source: RoutingEventSource | null = null;
  private attached = false;
  private probing = false;
  private probeController: AbortController | null = null;
  private refreshController: AbortController | null = null;
  private refreshInFlight: Promise<void> | null = null;
  private readonly env: RoutingFeedEnvironment;

  constructor(env: RoutingFeedEnvironment = {}) {
    this.env = env;
  }

  /** Stable getter for useSyncExternalStore. */
  getState = (): RoutingFeedState => this.state;

  /** Subscribe to state changes; returns an unsubscribe callback. */
  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  private setState(patch: Partial<RoutingFeedState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  private now(): number {
    return (this.env.now ?? Date.now)();
  }

  private resolveDocument(): VisibilityDocument | undefined {
    if (this.env.document) return this.env.document;
    return typeof document !== "undefined" ? (document as unknown as VisibilityDocument) : undefined;
  }

  private resolveWindow(): ShownWindow | undefined {
    if (this.env.windowTarget) return this.env.windowTarget;
    return typeof window !== "undefined" ? (window as unknown as ShownWindow) : undefined;
  }

  private isVisible(): boolean {
    const doc = this.resolveDocument();
    return !doc || doc.visibilityState !== "hidden";
  }

  private fetchSummary = async (signal?: AbortSignal): Promise<FetchResult> => {
    const fetchImpl = this.env.fetchImpl ?? (globalThis.fetch ? globalThis.fetch.bind(globalThis) : undefined);
    if (!fetchImpl) return { kind: "error" };
    try {
      const response = await fetchImpl(QUICK_PANEL_ROUTING_SUMMARY_PATH, {
        method: "GET",
        cache: "no-store",
        credentials: "same-origin",
        headers: { accept: "application/json" },
        signal,
      });
      if (response.status === 401 || response.status === 403) return { kind: "locked" };
      if (!response.ok) return { kind: "error" };
      const payload = await response.json();
      if (!isRoutingSnapshot(payload)) return { kind: "error" };
      return { kind: "snapshot", snapshot: payload };
    } catch {
      return { kind: "error" };
    }
  };

  private closeSource(): void {
    this.probeController?.abort();
    this.probeController = null;
    this.refreshController?.abort();
    this.refreshController = null;
    const source = this.source;
    this.source = null;
    if (!source) return;
    source.onopen = null;
    source.onmessage = null;
    source.onerror = null;
    try {
      source.close();
    } catch {
      // Closing an already closed EventSource must not break the panel
    }
  }

  private lock(): void {
    this.closeSource();
    this.setState({ status: "locked", snapshot: null, updatedAt: null });
  }

  private ensureSource(): void {
    if (this.source) return;
    const create = this.env.createEventSource
      ?? ((url: string) => new EventSource(url) as unknown as RoutingEventSource);
    this.setState({ status: "connecting" });
    let source: RoutingEventSource;
    try {
      source = create(QUICK_PANEL_ROUTING_STREAM_PATH);
    } catch {
      this.setState({ status: this.state.snapshot ? "reconnecting" : "offline" });
      return;
    }
    this.source = source;
    source.onopen = () => {
      if (this.source !== source) return;
      this.setState({ status: "live" });
    };
    source.onmessage = (event: MessageEvent) => {
      if (this.source !== source) return;
      let payload: unknown;
      try {
        payload = JSON.parse(String(event?.data ?? ""));
      } catch {
        return;
      }
      if (!isRoutingSnapshot(payload)) return;
      this.setState({ status: "live", snapshot: payload, updatedAt: this.now() });
    };
    source.onerror = () => {
      if (this.source !== source) return;
      if (this.state.status === "locked") return;
      this.setState({ status: this.state.snapshot ? "reconnecting" : "offline" });
      void this.probeAfterStreamError();
    };
  }

  private async probeAfterStreamError(): Promise<void> {
    if (this.probing) return;
    this.probing = true;
    const controller = new AbortController();
    this.probeController = controller;
    try {
      const result = await this.fetchSummary(controller.signal);
      if (controller.signal.aborted || !this.attached || !this.isVisible()) return;
      if (result.kind === "locked") {
        this.lock();
      } else if (result.kind === "snapshot") {
        // The JSON summary already proves the gateway is reachable, but the
        // status stays reconnecting until the stream itself delivers again.
        if (this.state.status === "locked") return;
        this.setState({ snapshot: result.snapshot, updatedAt: this.now() });
      }
    } finally {
      if (this.probeController === controller) this.probeController = null;
      this.probing = false;
    }
  }

  private sync(): void {
    if (!this.attached) return;
    if (!this.isVisible()) {
      this.closeSource();
      if (this.state.status !== "locked") this.setState({ status: "idle" });
      return;
    }
    if (this.state.status === "locked") return;
    this.ensureSource();
  }

  private onVisibility = (): void => {
    this.sync();
  };

  private onShown = (): void => {
    this.sync();
  };

  // The shell dispatches this when the reused window is collapsed; closing the
  // stream here is what keeps the routing tab free of background subscriptions
  private onHidden = (): void => {
    if (!this.attached) return;
    this.closeSource();
    if (this.state.status !== "locked") this.setState({ status: "idle" });
  };

  /** Start listening to lifecycle events and subscribe while visible. */
  attach(): void {
    if (this.attached) return;
    this.attached = true;
    this.resolveDocument()?.addEventListener("visibilitychange", this.onVisibility);
    this.resolveWindow()?.addEventListener(SHOWN_EVENT, this.onShown);
    this.resolveWindow()?.addEventListener(HIDDEN_EVENT, this.onHidden);
    this.sync();
  }

  /** Close the stream and detach every lifecycle listener. */
  detach(): void {
    if (!this.attached) return;
    this.attached = false;
    this.resolveDocument()?.removeEventListener("visibilitychange", this.onVisibility);
    this.resolveWindow()?.removeEventListener(SHOWN_EVENT, this.onShown);
    this.resolveWindow()?.removeEventListener(HIDDEN_EVENT, this.onHidden);
    this.closeSource();
    if (this.state.status !== "locked") this.setState({ status: "idle" });
  }

  /**
   * Fetch the summary once; used by the manual refresh button and by lock
   * recovery after the user signed in again.
   *
   * @return Resolves once the fetch result has been folded into the state
   */
  async refresh(): Promise<void> {
    if (this.refreshInFlight) return this.refreshInFlight;
    const controller = new AbortController();
    this.refreshController = controller;
    const operation = (async () => {
      const result = await this.fetchSummary(controller.signal);
      if (controller.signal.aborted || !this.attached || !this.isVisible()) return;
      if (result.kind === "locked") {
        this.lock();
        return;
      }
      if (result.kind === "snapshot") {
        this.setState({ snapshot: result.snapshot, updatedAt: this.now() });
        if (!this.source && this.state.status !== "locked") this.ensureSource();
        return;
      }
      if (!this.state.snapshot) this.setState({ status: "offline" });
    })();
    this.refreshInFlight = operation;
    try {
      await operation;
    } finally {
      if (this.refreshController === controller) this.refreshController = null;
      if (this.refreshInFlight === operation) this.refreshInFlight = null;
    }
  }
}

/**
 * Create a routing feed controller with optional injectable environment.
 *
 * @param env Fetch, EventSource, lifecycle and clock overrides for tests
 * @return The controller used by the routing page hook
 */
export function createQuickPanelRoutingFeed(env: RoutingFeedEnvironment = {}): QuickPanelRoutingFeed {
  return new QuickPanelRoutingFeed(env);
}
