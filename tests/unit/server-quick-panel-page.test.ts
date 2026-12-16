import { describe, it, expect, afterAll } from "vitest";
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isPanelPagePath, servePanelPage } from "@/server/static";

const root = mkdtempSync(join(tmpdir(), "orlaya-panel-page-"));
mkdirSync(join(root, "panel"), { recursive: true });
writeFileSync(join(root, "panel", "index.html"), "<html>MAIN SHELL</html>");
writeFileSync(join(root, "panel", "quick-panel.html"), "<html>QUICK PANEL SHELL</html>");

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("panel page routing", () => {
  it("registers the quick panel page path", () => {
    expect(isPanelPagePath("/quick-panel")).toBe(true);
    expect(isPanelPagePath("/quick-panel/")).toBe(false);
    expect(isPanelPagePath("/quick-panel-evil")).toBe(false);
    expect(isPanelPagePath("/quick-panel/../dashboard")).toBe(false);
    expect(isPanelPagePath("/dashboard")).toBe(true);
  });

  it("serves the dedicated quick panel shell only for /quick-panel", async () => {
    const response = await servePanelPage({ rootDir: root }, "/quick-panel", "GET");
    expect(response).not.toBeNull();
    expect(response!.status).toBe(200);
    expect(response!.headers.get("content-type")).toContain("text/html");
    expect(response!.headers.get("cache-control")).toBe("no-store");
    expect(await response!.text()).toContain("QUICK PANEL SHELL");
  });

  it("keeps serving the dashboard shell for the main window pages", async () => {
    const response = await servePanelPage({ rootDir: root }, "/dashboard/usage", "GET");
    expect(await response!.text()).toContain("MAIN SHELL");
  });

  it("does not serve a panel for unregistered paths", async () => {
    expect(await servePanelPage({ rootDir: root }, "/quick-panel/x", "GET")).toBeNull();
  });
});
