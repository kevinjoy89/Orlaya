#!/usr/bin/env node
import { execFileSync } from "node:child_process";

const desktop = "Desktop (Tauri v2 + Node sidecar)";

/**
 * Read JSON from the current repository through the authenticated GitHub CLI
 * @param {string[]} args GitHub CLI arguments
 * @returns {unknown} Parsed response
 * @throws {Error} If GitHub cannot provide the requested data
 */
function github(args) {
  return JSON.parse(execFileSync("gh", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }));
}

/**
 * Report the latest run of each workflow for exactly one commit
 * @param {string} sha Full commit hash
 * @param {Function} read GitHub JSON reader
 * @returns {{lines: string[], code: number}} Report and process exit code
 * @throws {Error} If a run belongs to another commit or a request fails
 */
export function summarize(sha, read = github) {
  const runs = read(["run", "list", "--commit", sha, "--limit", "100", "--json", "databaseId,workflowName,headSha"]);
  const lines = [`Commit ${sha}`];
  let failed = false;
  let pending = false;
  for (const name of ["CI", desktop]) {
    const latest = runs.find(run => run.headSha === sha && run.workflowName === name);
    if (!latest) {
      lines.push(`${name}: NO RUN`);
      pending = true;
      continue;
    }
    const id = String(latest.databaseId);
    const run = read(["run", "view", id, "--json", "headSha,attempt,status,conclusion,url,jobs"]);
    if (run.headSha !== sha) throw new Error("Unexpected commit in workflow response");
    const passed = run.jobs.filter(job => job.conclusion === "success").length;
    lines.push(`${name}: ${run.conclusion || run.status} (${passed}/${run.jobs.length} jobs passed, attempt ${run.attempt}) ${run.url}`);
    if (run.status !== "completed") pending = true;
    else if (run.conclusion !== "success") failed = true;

    for (const job of run.jobs) {
      if (job.conclusion === "success") continue;
      const step = job.steps?.find(item => item.conclusion === "failure" || item.status === "in_progress");
      let detail = step?.name;
      if (job.conclusion === "cancelled") {
        const annotations = read(["api", `repos/{owner}/{repo}/check-runs/${job.databaseId}/annotations`]);
        detail = annotations.some(item => /not acquired by Runner/i.test(item.message))
          ? "runner unavailable" : "cancellation reason unconfirmed";
      }
      lines.push(`  ${job.name}: ${job.conclusion || job.status}${detail ? " - " + detail : ""}`);
    }
    if (name === desktop) {
      const { artifacts } = read(["api", `repos/{owner}/{repo}/actions/runs/${id}/artifacts?per_page=100`]);
      const packages = run.jobs.filter(job => job.name.startsWith("package ("));
      const missing = packages.filter(job => {
        const slug = job.name.slice("package (".length, -1);
        return !artifacts.some(item => !item.expired && item.name === "desktop-tauri-" + slug);
      });
      lines.push(`  Artifacts: ${packages.length - missing.length}/${packages.length} available`);
      for (const job of missing) lines.push(`  Missing: ${job.name}`);
    }
  }
  return { lines, code: failed ? 1 : pending ? 3 : 0 };
}

if (import.meta.main) {
  try {
    const ref = process.argv[2] || "HEAD";
    const sha = execFileSync("git", ["rev-parse", "--verify", "--end-of-options", ref + "^{commit}"], { encoding: "utf8" }).trim();
    const { lines, code } = summarize(sha);
    console.log(lines.join("\n"));
    process.exitCode = code;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 2;
  }
}
