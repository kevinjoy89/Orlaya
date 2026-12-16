# GitHub Issues

Track issues and specs in `kevinjoy89/Orlaya` using `gh`.
Before the first issue creation in a session, check `gh repo view --json nameWithOwner`.
If the target differs, confirm it with the user before publishing.

- Publish with `gh issue create --title "..." --body-file -` and pass the body on stdin.
- Fetch with `gh issue view <n> --json number,title,body,labels,comments`.
- List open issues with `gh issue list --state open`. Filter with `--label` as needed.
- Change labels with `gh issue edit <n> --add-label "..."` or `--remove-label "..."`.
- Explain the resolution with `gh issue comment <n> --body "..."` before `gh issue close <n>`.

Use GitHub sub-issues and dependencies for parent and blocker relationships.
If unavailable, put `Part of #<parent>` and `Blocked by: #<n>` at the top of the child body.
Work can start once all blockers are closed.

## Pull requests as a triage surface

**PRs as a request surface: no.**
