// @vitest-environment jsdom
import { enter } from "./providerInput";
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

const field = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
const key = () => field("Provider API key (optional)");
const model = () => field("Default model (optional)");
const button = (text: string) => Array.from(document.querySelectorAll("button"))
  .find(el => el.textContent?.trim() === text)!;

describe.each(["openai", "anthropic"])("%s setup", variant => {
  const show = (isOpen = true) => act(() => root.render(
    <AddCompatibleModal variant={variant} isOpen={isOpen} onClose={close} onCreated={created} />
  ));

  it("searches discovered models and saves the selection without another check", async () => {
    show();
    enter(field("Name"), "Team");
    enter(field("Prefix"), "team");
    enter(field("Base URL"), "https://team.example/v1");
    enter(key(), "synthetic");
    expect(field("Search models")).toBeNull();
    fetchMock.mockResolvedValueOnce(Response.json({ valid: true, models: ["alpha", "beta"] }));
    await act(async () => button("Fetch models").click());
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toMatchObject({
      apiKey: "synthetic", type: variant + "-compatible", includeModels: true, baseUrl: "https://team.example/v1",
    });
    expect(document.body.textContent).toContain("Endpoint verified");
    enter(field("Search models"), "ET");
    expect(button("alpha")).toBeUndefined();
    await act(async () => button("beta").click());
    expect(model().value).toBe("beta");
    expect(document.body.textContent).toContain("Endpoint verified");
    fetchMock.mockResolvedValueOnce(Response.json({ node: { id: "new" } }));
    await act(async () => button("Create").click());
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).defaultModel).toBe("beta");
    expect(created).toHaveBeenCalledOnce();
  });

  it.each([true, false])("allows manual entry after discovery without candidates (valid %s)", async valid => {
    show();
    enter(key(), "synthetic");
    fetchMock.mockResolvedValueOnce(Response.json(valid ? { valid, models: [] } : { valid, error: "synthetic" }));
    await act(async () => button("Fetch models").click());
    expect(field("Search models")).toBeNull();
    expect(document.body.textContent).not.toContain("synthetic");
    expect(document.body.textContent).toContain(valid ? "No models returned" : "Failed to fetch models");
    if (valid) expect(document.body.textContent).toContain("Endpoint verified");
    enter(model(), "manual");
    expect(model().value).toBe("manual");
    await act(async () => button("Cancel").click());
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(created).not.toHaveBeenCalled();
  });

  it("invalidates completed and pending checks when changing the model", async () => {
    show();
    enter(key(), "synthetic");
    enter(model(), "first");
    fetchMock.mockResolvedValueOnce(Response.json({ valid: true, method: "chat" }));
    await act(async () => button("Verify").click());
    expect(document.body.textContent).toContain("Endpoint verified");
    enter(model(), "second");
    expect(document.body.textContent).not.toContain("Endpoint verified");

    let finish!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
    await act(async () => button("Verify").click());
    enter(model(), "third");
    await act(async () => finish(Response.json({ valid: true, method: "chat" })));
    expect(document.body.textContent).not.toContain("Endpoint verified");
    expect(button("Verify").disabled).toBe(false);
  });

  it("ignores a late listing and clears verification after edits", async () => {
    show();
    enter(key(), "old");
    let finish!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise<Response>(resolve => { finish = resolve; }));
    await act(async () => button("Fetch models").click());
    enter(key(), "new");
    fetchMock.mockResolvedValueOnce(Response.json({ valid: true, models: ["current"] }));
    await act(async () => button("Fetch models").click());
    await act(async () => finish(Response.json({ valid: true, models: ["obsolete"] })));
    expect(button("current")).toBeDefined();
    expect(button("obsolete")).toBeUndefined();
    expect(document.body.textContent).toContain("Endpoint verified");
    enter(field("Base URL"), "https://another.example/v1");
    expect(document.body.textContent).not.toContain("Endpoint verified");
    expect(field("Search models")).toBeNull();
    if (variant === "openai") {
      fetchMock.mockResolvedValueOnce(Response.json({ valid: true, models: ["other"] }));
      await act(async () => button("Fetch models").click());
      const protocol = document.querySelector("select")!;
      act(() => {
        protocol.value = "responses";
        protocol.dispatchEvent(new Event("change", { bubbles: true }));
      });
      expect(field("Search models")).toBeNull();
      expect(document.body.textContent).not.toContain("Endpoint verified");
    }
  });

  it("saves the verified key and manual model only on creation", async () => {
    show();
    expect(document.body.textContent).toContain("Saved when you create the provider");
    enter(field("Name"), "Team");
    enter(field("Prefix"), "team");
    enter(field("Base URL"), "http://localhost:9000/v1");
    enter(key(), "fake-key");
    enter(model(), "custom");
    fetchMock.mockResolvedValueOnce(Response.json({ valid: true }));
    await act(async () => button("Verify").click());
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
    await act(async () => button("Verify").click());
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

  it("reuses the request ID after losing the response only within the same draft", async () => {
    show();
    const submit = async () => {
      enter(field("Name"), "Team");
      enter(field("Prefix"), "team");
      await act(async () => button("Create").click());
      return JSON.parse(fetchMock.mock.lastCall![1].body).requestId;
    };
    fetchMock.mockRejectedValueOnce(new TypeError("Network error"))
      .mockResolvedValueOnce(Response.json({ node: { id: "one" } }))
      .mockResolvedValueOnce(Response.json({ node: { id: "two" } }));
    const initial = await submit();
    expect(initial).toMatch(/^[a-f0-9-]{36}$/);
    expect(await submit()).toBe(initial);
    show(false);
    show();
    expect(await submit()).not.toBe(initial);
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
