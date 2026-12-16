import { createElement, useState } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import TopModelsChart from "@/panel/pages/dashboard/usage/components/TopModelsChart";

vi.mock("react", async (importOriginal) => {
  const react = await importOriginal<typeof import("react")>();
  return { ...react, useState: vi.fn(react.useState) };
});

it.each([
  ["tokens", ["gpt-6.1-sol", "glm-5.3"], "4.98M"],
  ["requests", ["glm-5.3", "gpt-6.1-sol"], "10"],
])("merges matching model names across providers in the %s view", (mode, names, total) => {
  vi.mocked(useState).mockReturnValueOnce([mode, vi.fn()]);
  const markup = renderToStaticMarkup(createElement(TopModelsChart, { byModel: {
    "gpt-6.1-sol (openai)": { rawModel: "gpt-6.1-sol", promptTokens: 2_000_000, completionTokens: 440_000, requests: 2 },
    "gpt-6.1-sol (custom-a)": { rawModel: "gpt-6.1-sol", promptTokens: 1_500_000, completionTokens: 430_000, requests: 5 },
    "gpt-6.1-sol (custom-b)": { rawModel: "gpt-6.1-sol", promptTokens: 600_000, completionTokens: 9_490, requests: 3 },
    "glm-5.3 (zhipu)": { rawModel: "glm-5.3", promptTokens: 785, requests: 20 },
    unused: { rawModel: "unused" },
  } }));
  expect(Array.from(markup.matchAll(/class="uc-hbar-label" title="([^"]+)"/g), ([, name]) => name)).toEqual(names);
  expect(markup).toContain(`class="uc-hbar-val uc-num">${total}</div>`);
  expect(markup).toContain('width:100%');
  if (mode === "requests") expect(markup).toContain('width:50%');
});

it("merges before ranking and selecting the top five models", () => {
  const byModel = Object.fromEntries([500, 400, 300, 200, 100].map((tokens) => [
    `model-${tokens}`, { rawModel: `model-${tokens}`, promptTokens: tokens },
  ]));
  for (let i = 0; i < 6; i++) {
    byModel[`shared (${i})`] = { rawModel: "shared", promptTokens: 100 };
  }
  const markup = renderToStaticMarkup(createElement(TopModelsChart, { byModel }));
  expect(Array.from(markup.matchAll(/class="uc-hbar-label" title="([^"]+)"/g), ([, name]) => name))
    .toEqual(["shared", "model-500", "model-400", "model-300", "model-200"]);
  expect(markup).toContain('class="uc-hbar-val uc-num">600</div>');
});

it.each([undefined, null, {}])("renders the empty state for %s", (byModel) => {
  const markup = renderToStaticMarkup(createElement(TopModelsChart, { byModel }));
  expect(markup).toContain('class="uc-empty"');
  expect(markup).not.toContain('class="uc-hbar-row"');
});
