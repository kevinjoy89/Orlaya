import { expect, it, vi } from "vitest";
import { summarize } from "../../tools/ci-status.mjs";

const desktop = "Desktop (Tauri v2 + Node sidecar)";
const sha = "abc";
const runs = [
  { headSha: "other", workflowName: "CI", databaseId: 4 },
  { headSha: sha, workflowName: "CI", databaseId: 3 },
  { headSha: sha, workflowName: desktop, databaseId: 2 },
  { headSha: sha, workflowName: "CI", databaseId: 1 },
];
const success = { headSha: sha, status: "completed", conclusion: "success", attempt: 1, jobs: [], url: "run" };

it("selects the latest matching commit and counts only available release artifacts", () => {
  const read = vi.fn().mockReturnValueOnce(runs).mockReturnValueOnce(success)
    .mockReturnValueOnce({ ...success, attempt: 2, jobs: [
      { name: "package (linux)", conclusion: "success" },
      { name: "package (mac)", conclusion: "success" },
    ] })
    .mockReturnValueOnce({ artifacts: [
      { name: "desktop-tauri-linux" }, { name: "desktop-tauri-mac", expired: true }, { name: "staging-evidence-mac" },
    ] });
  const result = summarize(sha, read);
  expect(read.mock.calls[1][0][2]).toBe("3");
  expect(result.code).toBe(0);
  expect(result.lines.join("\n")).toContain("attempt 2");
  expect(result.lines).toContain("  Artifacts: 1/2 available");
  expect(result.lines).toContain("  Missing: package (mac)");
});

it("distinguishes missing runs and pending checks from success", () => {
  const read = vi.fn().mockReturnValueOnce([runs[1]]).mockReturnValueOnce({
    ...success, status: "in_progress", conclusion: "", jobs: [{ name: "Smoke", status: "queued" }],
  });
  const result = summarize(sha, read);
  expect(result.code).toBe(3);
  expect(result.lines).toContain("  Smoke: queued");
  expect(result.lines).toContain(desktop + ": NO RUN");
});

it("reports the failing step and attributes cancellation only with runner evidence", () => {
  const read = vi.fn().mockReturnValueOnce(runs).mockReturnValueOnce({
    ...success, conclusion: "failure", jobs: [
      { name: "Tests", conclusion: "failure", steps: [{ name: "Gate", conclusion: "failure" }] },
    ],
  }).mockReturnValueOnce({ ...success, conclusion: "failure", jobs: [
    { name: "Intel", conclusion: "cancelled", databaseId: 10 },
    { name: "ARM", conclusion: "cancelled", databaseId: 11 },
  ] }).mockReturnValueOnce([{ message: "The job was not acquired by Runner" }])
    .mockReturnValueOnce([]).mockReturnValueOnce({ artifacts: [] });
  const result = summarize(sha, read);
  expect(result.code).toBe(1);
  expect(result.lines).toContain("  Tests: failure - Gate");
  expect(result.lines).toContain("  Intel: cancelled - runner unavailable");
  expect(result.lines).toContain("  ARM: cancelled - cancellation reason unconfirmed");
});

it("rejects a mismatched response", () => {
  const read = vi.fn().mockReturnValueOnce(runs).mockReturnValueOnce({ ...success, headSha: "other" });
  expect(() => summarize(sha, read)).toThrow("Unexpected commit");
});
