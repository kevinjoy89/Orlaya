# Parallel work: one writer per worktree

When several agents build tickets at once, the expensive failures are not merge conflicts. They are writes that land in a tree someone else is also editing, because git has no idea two processes are sharing one working directory. This page is the rule that prevents them.

## The rule

**A worktree has exactly one writer at a time.** The writer is the agent that was assigned it, and it stays the writer until it stops. Everyone else treats that worktree as read-only: read a file, run a check, but never edit or commit.

This matters because `git add -A` stages whatever is on disk, including changes another agent made minutes ago. In a sixteen-ticket build a parent agent committed its own timing change with `git add -A` while a child was mid-edit in the same worktree, and the child's test fixture fix rode along in the commit. The commit's message described one change and the diff contained two. Fixing it later meant rewriting history.

## Worktree setup

A worktree gets its dependencies through symlinks to the main checkout. The two paths inside subdirectories sit one level deeper than the root one:

```bash
git worktree add .worktrees/<name> -b <branch> <base>
cd .worktrees/<name>
ln -s ../../node_modules node_modules
ln -s ../../../tests/node_modules tests/node_modules
ln -s ../../../desktop-tauri/node_modules desktop-tauri/node_modules
```

Add `.worktrees/` (and `.cargo-target/` for sandboxed Cargo runs) to `.git/info/exclude` so the main checkout stays clean. The wrong relative depth fails silently until vitest or tsc cannot resolve a package; the worktree is missing its dependencies, not the code.

## Before you commit

1. `git status --short` and read every path. If any path is outside the scope you declared when you took the task, stop and find out who wrote it.
2. Prefer `git add <path>` over `git add -A`. The blanket form is what turns another agent's work in progress into your commit.
3. `git log --oneline -1` after committing, and check the stat: `git show --stat HEAD`. A file count larger than you expect is the same signal, caught one step later.

## Before you dispatch

1. Confirm the worktree is clean, or that whoever left it dirty has stopped.
2. Put the owned paths in the task's write scope so a second agent can see the collision without asking.
3. Do not dispatch two agents at the same worktree for the same ticket. If the first one stalls, stop it explicitly before handing the tree over; a stalled agent that wakes up later will write into the new owner's tree.

Two agents were dispatched at the same settings worktree for the same ticket in the build that produced this page. The second one noticed the files changing under it and stopped, twice. It cost a full round trip to establish what a one-line ownership note would have said.

## When a worktree is shared anyway

Some steps genuinely need two processes: building while another reads logs, or running a self-test while another inspects output. Those are fine, with one constraint: the readers must not write. Concretely, a verify run and a build may share a tree; two builds, or a build and a commit, may not.

## Recovering from a mixed commit

If a commit already contains another agent's work:

- Do not amend it if later commits depend on it, and never amend a commit that has been pushed.
- If it is unpushed and at the tip of a branch, `git reset --soft HEAD~1`, re-stage by path, and make two commits.
- If later commits sit on top, rewriting means replaying them. Take a backup branch first (`git branch backup/<name> <sha>`), then rebase with `--rebase-merges` so the merge commits survive, and prove the rewrite kept the content: `git diff <backup> <branch>` must be empty and every surviving commit's tree hash should match its old counterpart.
