import { expect, it, vi } from "vitest";
import { useQuickPanelSession } from "@/panel/pages/quick-panel/useQuickPanelSession";
import { useUsageOverview } from "@/panel/pages/quick-panel/useUsageOverview";
import { useUsageCost } from "@/panel/pages/quick-panel/cost/useUsageCost";

const effects = vi.hoisted(() => [] as Array<() => void | (() => void)>);
vi.mock("react", () => ({
  useCallback: (callback: unknown) => callback,
  useState: (initial: unknown) => [typeof initial === "function" ? initial() : initial, vi.fn()],
  useRef: (current: unknown) => ({ current }),
  useMemo: (factory: () => unknown) => factory(),
  useSyncExternalStore: (_subscribe: unknown, read: () => unknown) => read(),
  useEffect: (effect: () => void) => effects.push(effect),
  useLayoutEffect: (effect: () => void) => effects.push(effect),
}));

it("keeps a new identity dormant when its session probe settles after the shell hid", async () => {
  const loadDefaults = vi.fn(async () => ({ source: "local", period: "day" }));
  const fetchSummary = vi.fn();
  const timer = { setInterval: vi.fn(), clearInterval: vi.fn() };
  vi.stubGlobal("window", new EventTarget());
  useUsageOverview({ enabled: true, visible: false, identity: "other", loadDefaults, fetchSummary, timer });
  useUsageCost({ enabled: true, visible: false, source: "gateway", period: "day", fetchSummary });
  const cleanup = effects.splice(0).map(effect => effect());
  try {
    await Promise.resolve();
    expect(fetchSummary).not.toHaveBeenCalled();
    expect(timer.setInterval).not.toHaveBeenCalled();
    expect(loadDefaults).not.toHaveBeenCalled();
  } finally {
    cleanup.forEach(dispose => dispose?.());
    vi.unstubAllGlobals();
  }
});

it("aborts an old ready probe when quota access expires, then checks again on show", async () => {
  const pending = Promise.withResolvers<{ status: "ready"; identity: string }>();
  const report = vi.fn();
  const probe = vi.fn().mockReturnValue(pending.promise);
  const shell = new EventTarget();
  const doc = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("window", shell);
  vi.stubGlobal("document", doc);
  const { expire } = useQuickPanelSession({ report, probe });
  const cleanup = effects.splice(0).map(effect => effect());
  try {
    expire();
    expect(probe.mock.calls[0][1].aborted).toBe(true);
    pending.resolve({ status: "ready", identity: "old" });
    await pending.promise;
    expect(report.mock.calls).toEqual([["locked"]]);
    shell.dispatchEvent(new Event("orlaya:quick-panel-hidden"));
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(probe).toHaveBeenCalledTimes(1);
    shell.dispatchEvent(new Event("orlaya:quick-panel-shown"));
    expect(probe).toHaveBeenCalledTimes(2);
  } finally {
    cleanup.forEach(dispose => dispose?.());
    vi.unstubAllGlobals();
  }
});
