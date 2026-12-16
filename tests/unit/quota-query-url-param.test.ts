/**
 * Tests for #4217 — Quota Query URL ?provider= parameter support.
 *
 * Visiting /dashboard/quota-query?provider=codex must preselect that provider,
 * switching providers must write the selection back to the URL, and selecting
 * "all" must drop the parameter while preserving unrelated query parameters.
 *
 * ProviderLimits is a JSX page component, so the URL contract is covered
 * through the shared helpers it calls plus a wiring assertion on the source.
 */

import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { buildProviderFilterUrl, readProviderFilter } from "../src/shared/utils/quotaProviderFilter";

const src = fs.readFileSync(
  path.resolve("../src/panel/pages/dashboard/usage/components/ProviderLimits/index.tsx"),
  "utf-8"
);

describe("ProviderLimits — URL ?provider= sync (#4217)", () => {
  it("initializes providerFilter from ?provider=codex", () => {
    expect(readProviderFilter("?provider=codex")).toBe("codex");
    expect(readProviderFilter("provider=codex")).toBe("codex");
  });

  it("defaults to all providers when the parameter is absent", () => {
    expect(readProviderFilter("")).toBe("all");
    expect(readProviderFilter("?tab=usage")).toBe("all");
  });

  it("writes the selected provider back while preserving other parameters", () => {
    expect(buildProviderFilterUrl("/dashboard/quota-query", "?provider=codex&tab=usage", "claude")).toBe(
      "/dashboard/quota-query?provider=claude&tab=usage",
    );
  });

  it("drops the parameter when all providers are selected", () => {
    expect(buildProviderFilterUrl("/dashboard/quota-query", "?provider=codex&tab=usage", "all")).toBe(
      "/dashboard/quota-query?tab=usage",
    );
  });

  it("omits the query string when nothing remains", () => {
    expect(buildProviderFilterUrl("/dashboard/quota-query", "?provider=codex", "all")).toBe(
      "/dashboard/quota-query",
    );
  });

  it("keeps ProviderLimits wired to the helper functions", () => {
    expect(src).toContain("readProviderFilter");
    expect(src).toContain("buildProviderFilterUrl");
    expect(src).toContain('from "react-router"');
  });
});
