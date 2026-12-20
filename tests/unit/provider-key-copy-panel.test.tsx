// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ConnectionRow from "@/panel/pages/dashboard/providers/[id]/ConnectionRow";

const keys = new Map([
  ["/api/providers/first/copy-key", "example-first-1234"],
  ["/api/providers/second/copy-key", "example-second-5678"],
]);
const fetchKey = vi.fn(async (path: string) => Response.json({ apiKey: keys.get(path) }));
const writeText = vi.fn(async (_text: string) => {});
const host = document.createElement("div");
let root: ReturnType<typeof createRoot>;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetchKey);
  Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
  document.documentElement.lang = "en";
  root = createRoot(host);
  await act(() => root.render(<>
    <ConnectionRow connection={{ id: "first", authType: "apikey", apiKeyMasked: "••••1234" }} />
    <ConnectionRow connection={{ id: "second", provider: "xiaomi-mimo", authType: "api_key", apiKeyMasked: "••••5678" }} />
    <ConnectionRow connection={{ id: "session", authType: "cookie" }} />
  </>));
});

afterEach(async () => {
  await act(() => root.unmount());
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  Reflect.deleteProperty(navigator, "clipboard");
});

/**
 * Locate the copy control identified by the displayed credential
 * @param suffix Visible key suffix
 * @returns The matching button
 */
function copyButton(suffix: string) {
  return Array.from(host.querySelectorAll("button")).find(button => button.textContent.includes("••••" + suffix))!;
}

it("copies one key per click without prefetching or displaying secrets", async () => {
  expect(fetchKey).not.toHaveBeenCalled();
  expect(host.textContent.match(/Copy/g)).toHaveLength(2);
  for (const suffix of ["1234", "5678", "1234"]) {
    await act(() => copyButton(suffix).click());
    expect(host.textContent).toContain("Copied!");
    expect(host.textContent).not.toContain("example-");
  }
  expect(writeText.mock.calls).toEqual([["example-first-1234"], ["example-second-5678"], ["example-first-1234"]]);
});

it("reports a read failure without writing placeholder content", async () => {
  fetchKey.mockResolvedValueOnce(Response.json({ error: "example-private" }, { status: 404 }));
  await act(() => copyButton("1234").click());
  expect(writeText).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Copy failed");
  expect(host.textContent).not.toMatch(/example-|Copied!/);
});

it("starts a deferred clipboard write during the click and reports rejection without success", async () => {
  const pending = Promise.withResolvers<void>();
  const write = vi.fn(() => pending.promise);
  vi.stubGlobal("ClipboardItem", class {
    /** @param data Deferred plain text supplied to the clipboard */
    constructor(readonly data: Record<string, Promise<Blob>>) {}
  });
  Object.assign(navigator.clipboard, { write });
  await act(() => {
    copyButton("1234").click();
    expect(write).toHaveBeenCalledTimes(1);
  });
  expect(host.textContent).not.toContain("Copied!");
  await act(() => pending.reject(new Error("example-private")));
  expect(host.textContent).toContain("Copy failed");
  expect(host.textContent).not.toMatch(/example-|Copied!/);
  expect(writeText).not.toHaveBeenCalled();
});
