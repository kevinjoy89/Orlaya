// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import AddCompatibleModal from "@/panel/pages/dashboard/providers/components/AddCompatibleModal";

let root: Root;
const fetchMock = vi.fn();
const created = vi.fn();
const close = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("React", React);
  vi.stubGlobal("fetch", fetchMock);
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

/**
 * Enter text through the browser input event
 * @param input Editable control
 * @param value Simulated user input
 */
function enter(input: HTMLInputElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

const field = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
const key = () => field("Provider API key (optional)");
const model = () => field("Default model (optional)");
const button = (text: string) => Array.from(document.querySelectorAll("button"))
  .find(el => el.textContent?.trim() === text)!;

describe.each(["openai", "anthropic"])("%s setup", variant => {
  const show = (isOpen = true) => act(() => root.render(
    <AddCompatibleModal variant={variant} isOpen={isOpen} onClose={close} onCreated={created} />
  ));

  it("saves the verified key and manual model only on creation", async () => {
    show();
    expect(document.body.textContent).toContain("Saved when you create the provider");
    enter(field("Name"), "Team");
    enter(field("Prefix"), "team");
    enter(field("Base URL"), "http://localhost:9000/v1");
    enter(key(), "fake-key");
    enter(model(), "custom");
    fetchMock.mockResolvedValueOnce(Response.json({ valid: true }));
    await act(async () => button("Check").click());
    expect(document.body.textContent).toContain("Endpoint verified");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/provider-nodes/validate");
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      apiKey: "fake-key", modelId: "custom", baseUrl: "http://localhost:9000/v1",
    });
    fetchMock.mockResolvedValueOnce(Response.json({ node: { id: "new" } }));
    await act(async () => button("Create").click());
    expect(created).toHaveBeenCalledWith({ id: "new" });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({
      apiKey: "fake-key", defaultModel: "custom", type: variant + "-compatible",
    });
  });

  it("discards verified credentials on cancel without saving anything", async () => {
    show();
    enter(key(), "discard");
    enter(model(), "discard-model");
    fetchMock.mockResolvedValueOnce(Response.json({ valid: true }));
    await act(async () => button("Check").click());
    await act(async () => button("Cancel").click());
    expect(close).toHaveBeenCalled();
    show(false);
    show();
    expect(key().value).toBe("");
    expect(model().value).toBe("");
    expect(document.body.textContent).not.toContain("Endpoint verified");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(created).not.toHaveBeenCalled();
  });

  it("submits once on double click and keeps a failed draft for retry", async () => {
    show();
    enter(field("Name"), "Team");
    enter(field("Prefix"), "team");
    enter(key(), "fake-key");
    enter(model(), "custom");
    fetchMock.mockResolvedValueOnce(Response.json({ error: "fake-key" }, { status: 500 }));
    await act(async () => {
      button("Create").click();
      button("Create").click();
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(created).not.toHaveBeenCalled();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Could not save");
    expect(document.body.textContent).not.toContain("fake-key");
    expect(key().value).toBe("fake-key");
    expect(model().value).toBe("custom");
    fetchMock.mockResolvedValueOnce(Response.json({ node: { id: "new" } }));
    await act(async () => button("Create").click());
    expect(created).toHaveBeenCalledTimes(1);
  });

  it.each(["", "fake-key"])("allows creation without a model for key '%s'", async (value) => {
    show();
    enter(field("Name"), "Team");
    enter(field("Prefix"), "team");
    enter(key(), value);
    fetchMock.mockResolvedValueOnce(Response.json({ node: { id: "new" } }));
    await act(async () => button("Create").click());
    expect(created).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(payload.apiKey).toBe(value || undefined);
    expect(payload.defaultModel).toBeUndefined();
  });
});
