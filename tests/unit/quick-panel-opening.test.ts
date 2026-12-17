import { expect, it, vi } from "vitest";
import { useQuickPanelRefresh } from "@/panel/pages/quick-panel/useQuickPanelRefresh";

const effects = vi.hoisted(() => [] as Array<() => void | (() => void)>);
vi.mock("react", () => ({
  useState: (initial: unknown) => [initial, vi.fn()],
  useRef: (current: unknown) => ({ current }),
  useEffect: (effect: () => void) => effects.push(effect),
}));

it("applies the async opening preference only for the newest open and respects navigation", async () => {
  const target = new EventTarget();
  const initial = Promise.withResolvers<unknown>();
  const first = Promise.withResolvers<unknown>();
  const second = Promise.withResolvers<unknown>();
  const last = Promise.withResolvers<unknown>();
  const loadDefaults = vi.fn().mockReturnValueOnce(initial.promise).mockReturnValueOnce(first.promise)
    .mockReturnValueOnce(second.promise).mockReturnValueOnce(last.promise);
  const apply = vi.fn();
  const { cancelOpening } = useQuickPanelRefresh({ enabled: true, eventTarget: target, loadDefaults, onOpenPreferences: apply });
  const cleanup = effects.splice(0).map(effect => effect());
  initial.resolve({ defaultPage: "quota" });
  await initial.promise;
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({ defaultPage: "quota" }));
  target.dispatchEvent(new Event("orlaya:quick-panel-shown"));
  target.dispatchEvent(new Event("orlaya:quick-panel-shown"));
  second.resolve({ defaultPage: "routing" });
  await second.promise;
  first.resolve({ defaultPage: "usage" });
  await first.promise;
  expect(apply).toHaveBeenCalledTimes(2);
  expect(apply).toHaveBeenLastCalledWith(expect.objectContaining({ defaultPage: "routing" }));
  target.dispatchEvent(new Event("orlaya:quick-panel-refresh-settings-changed"));
  last.resolve({ defaultPage: "overview" });
  await last.promise;
  expect(apply).toHaveBeenCalledTimes(2);
  const pending = Promise.withResolvers<unknown>();
  loadDefaults.mockReturnValueOnce(pending.promise);
  target.dispatchEvent(new Event("orlaya:quick-panel-shown"));
  cancelOpening();
  pending.resolve({ defaultPage: "usage" });
  await pending.promise;
  expect(apply).toHaveBeenCalledTimes(2);
  cleanup.forEach(dispose => dispose?.());
});
