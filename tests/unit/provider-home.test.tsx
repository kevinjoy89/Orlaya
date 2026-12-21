// @vitest-environment jsdom
import { enter } from "./providerInput";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, expect, it, vi } from "vitest";
import ProvidersPage from "@/panel/pages/dashboard/providers/page";

let root: Root;

/**
 * Mount a fresh dashboard against saved gateway responses
 * @param connections Saved accounts
 * @param nodes Saved custom endpoints
 * @return Gateway requests for checking writes
 */
async function renderHome(connections: object[] = [], nodes: object[] = []) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const gateway = vi.fn(async (url: string, init?: RequestInit) => {
    if (url === "/api/providers") return Response.json({ connections });
    if (url === "/api/provider-nodes" && init?.method === "POST") {
      const input = JSON.parse(String(init.body));
      const node = { name: input.name, type: input.type, id: input.type + "-new" };
      nodes.push(node);
      return Response.json({ node }, { status: 201 });
    }
    if (url === "/api/provider-nodes") return Response.json({ nodes });
    return new Response(null, { status: 404 });
  });
  vi.stubGlobal("fetch", gateway);
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(<MemoryRouter><ProvidersPage /></MemoryRouter>));
  return gateway;
}

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("lists only saved providers once, including disabled, failed and keyless providers", async () => {
  await renderHome([
    { id: "1", provider: "kiro", authType: "oauth", isActive: false },
    { id: "2", provider: "kiro", authType: "api_key", isActive: false },
    { id: "3", provider: "claude", authType: "oauth", testStatus: "error" },
  ], [{ id: "openai-compatible-lab", type: "openai-compatible", name: "Lab" }]);
  expect(Array.from(document.links, link => link.pathname).sort()).toEqual([
    "/dashboard/providers/claude",
    "/dashboard/providers/kiro",
    "/dashboard/providers/openai-compatible-lab",
  ]);
});

it("keeps batch testing out of the supplier list", async () => {
  await renderHome([
    { id: "1", provider: "kiro", authType: "oauth", isActive: true },
    { id: "2", provider: "claude", authType: "apikey", isActive: true },
  ]);

  for (const label of [
    "Test all OAuth connections",
    "Test all Free connections",
    "Test all API Key connections",
  ]) {
    expect(document.body.textContent).not.toContain(label);
  }
  expect(Array.from(document.querySelectorAll("button")).some((button) =>
    button.textContent?.includes("Test all"),
  )).toBe(false);
});

/**
 * Click a visible action by its caption
 * @param label Button caption
 */
async function click(label: string) {
  const button = Array.from(document.querySelectorAll("button")).find(element =>
    element.textContent.endsWith(label));
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
}

it("opens one searchable catalog from an empty home and links to built-in setup", async () => {
  await renderHome();
  expect(document.links).toHaveLength(0);
  await click("Add Provider");
  expect(document.body.textContent).toContain("Claude Code");
  enter(document.querySelector('input[type="search"]')!, "  kiRO ");
  expect(Array.from(document.links, link => link.getAttribute("href"))).toEqual([
    "/dashboard/providers/kiro?kind=llm",
  ]);
});

it.each([
  ["OpenAI", "oc-prod", "openai-compatible"],
  ["Anthropic", "ac-prod", "anthropic-compatible"],
])("allows cancel and retry with %s after filtering out every provider", async (protocol, prefix, id) => {
  const gateway = await renderHome([{ id: "1", provider: "kiro", authType: "oauth" }]);
  const filter = document.querySelector("select")!;
  await act(async () => {
    filter.value = "inactive";
    filter.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(document.links).toHaveLength(0);
  await click("Add Provider");
  enter(document.querySelector('input[type="search"]')!, "no such provider");
  await click("Add " + protocol + " Compatible");
  const name = () => document.querySelector<HTMLInputElement>(`input[placeholder="${protocol} Compatible (Prod)"]`)!;
  enter(name(), "Discard");
  await click("Cancel");
  expect(gateway.mock.calls.some(([, init]) => init?.method === "POST")).toBe(false);
  await click("Add Provider");
  await click("Add " + protocol + " Compatible");
  expect(name().value).toBe("");
  enter(name(), "Lab");
  enter(document.querySelector(`input[placeholder="${prefix}"]`)!, "lab");
  await click("Create");
  expect(Array.from(document.links, link => link.getAttribute("href"))).toContain(
    `/dashboard/providers/${id}-new?kind=llm`,
  );
});

it("keeps the service kind when opening a built-in from an empty embedding home", async () => {
  await renderHome([{ id: "1", provider: "kiro", authType: "oauth" }]);
  await click("Embedding");
  expect(document.links).toHaveLength(0);
  await click("Add Provider");
  expect(document.body.textContent).toContain("Add Custom Embedding");
  expect(Array.from(document.links, link => link.getAttribute("href"))).toContain(
    "/dashboard/providers/openai?kind=embedding",
  );
});

it("identifies cookie credentials in catalog results", async () => {
  await renderHome();
  await click("Add Provider");
  enter(document.querySelector('input[type="search"]')!, "perplexity web");
  expect(document.links[0]?.textContent).toContain("Cookie");
});

it("reflects the gateway's saved connection after creating a custom provider", async () => {
  const connections: object[] = [];
  await renderHome(connections);
  await click("Add Provider");
  await click("Add OpenAI Compatible");
  enter(document.querySelector('input[placeholder="OpenAI Compatible (Prod)"]')!, "Lab");
  enter(document.querySelector('input[placeholder="oc-prod"]')!, "lab");
  enter(document.querySelector('input[type="password"]')!, "synthetic");
  connections.push({ id: "first", provider: "openai-compatible-new", authType: "apikey", isActive: true });
  await click("Create");
  expect(document.links[0].textContent).toContain("Connected");
});

it("keeps saved accounts manageable when their provider is hidden from new setups", async () => {
  await renderHome([{ id: "1", provider: "iflow", authType: "oauth", isActive: false }]);
  expect(document.links[0]?.textContent).toContain("iFlow AI");
  await click("Add Provider");
  enter(document.querySelector('input[type="search"]')!, "iFlow AI");
  expect(document.body.textContent).toContain("No providers match your search");
});

it("counts imported access tokens as active connections", async () => {
  await renderHome([{ id: "import", provider: "kiro", authType: "access_token", isActive: true }]);
  expect(document.links[0].textContent).toContain("Connected");
});
