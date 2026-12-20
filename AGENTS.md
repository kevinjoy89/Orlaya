# AGENTS.md

This file provides guidance to coding agents when working with code in this repository.

## What this is

**Orlaya** is a standalone desktop app that bundles an AI routing gateway and dashboard. The gateway exposes an OpenAI-compatible API under `/v1/*` and supports format translation, model-combo and account fallback, OAuth/API-key credential management, token refresh, quota and usage tracking, and optional cloud sync. See `GLOSSARY.md` for interface terminology. The rebrand policy requires a full cutover to Orlaya keys, directories, salts, and asset names. The repository address is `kevinjoy89/orlaya`.

The desktop app has two components.

- The **dashboard + gateway** (root `package.json`, `orlaya-app`) — a Node.js gateway that serves both the OpenAI-compatible API and the React console on one port (`node:http`-based, no web framework).
- The **desktop shell** (`desktop-tauri/`, `orlaya-tauri-shell`) — the Tauri v2 (Rust) app that wraps the gateway as a Node.js sidecar (`orlaya-node`, pinned in `tools/node-pin.json`). Its `package.json` version is the user-visible product version (source of truth, starting from `0.1.0`).

The code lives in `src/` (gateway runtime + route handlers + console components), `engine/` (the provider-agnostic routing/translation engine), `desktop-tauri/` (the Rust shell), and `tests/`.

## Agent skills

### Issue tracker

Track issues as local Markdown files under `.scratch/`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five triage roles use their default label names. See `docs/agents/triage-labels.md`.

### Domain docs

Orlaya uses a single-context layout with `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.

### Parallel work

One writer per worktree: read `docs/agents/parallel-work.md` before dispatching another agent or committing in a tree someone else may be editing.

## Commands

### Desktop development

Use Node.js 26 LTS with npm 11 to match the CI packaging job and pinned gateway sidecar. Desktop development also requires a stable Rust toolchain and the platform prerequisites listed in README.md.

Run these commands from the repo root.

```bash
npm --prefix desktop-tauri install
npm --prefix desktop-tauri run gateway:build
npm --prefix desktop-tauri run dev
```

- `gateway:build` calls `tools/build-server.mjs`, which installs dependencies, builds the panel with Vite, and assembles the payload in `build/gateway/server/` (esbuild gateway bundle + panel assets + runtime packages). Rebuild the payload before testing gateway source changes in the shell.
- `dev` stages the pinned Node sidecar and launches Tauri with the existing payload. The shell injects `ORLAYA_PANEL_GUARD` and `ORLAYA_PANEL_GUARD_TOKEN` for `custom-server.js`.
- The root package provides `npm run build` (panel + candidate payload under `build/candidate/server`) and `npm run gateway:build` (the packaged payload under `build/gateway/server`).
- The desktop gateway binds to `127.0.0.1` and starts looking for an available port at **20128**. The dashboard is at `/dashboard` and the API is under `/v1`.
- Run `npx eslint .` for JavaScript and TypeScript linting; run `npx tsc --noEmit` for TypeScript checking.

### Tests

Vitest runs from the separate `tests/` package. Install root dependencies first because tests import gateway code.

```bash
npm install
cd tests
npm install
npm test
npx vitest run unit/capabilities.test.ts
```

`tests/vitest.config.ts` collects `.test.ts` and `.test.tsx` files and resolves the `engine` and `@/` aliases. CI runs the suite on pushes to `main` or `master` and on pull requests. The regression gate reads the fresh Vitest JSON report and flags failures absent from `tests/__baseline__/known-fails.txt`, including file-level collection errors. Remove a test's entry when fixing a known failure. Keep suites with unavailable prerequisites excluded or skipped.

Run the same gate locally from the repo root. Run the second command even if Vitest reports failures.

```bash
(cd tests && npx vitest run --reporter=json --outputFile=../test-results.json)
node tests/__baseline__/verify-no-regression.mjs test-results.json
```

- `node tools/ci-status.mjs [ref]` reports the latest CI and Desktop runs for one commit, including unfinished jobs and available artifacts (exit 0–3). Reach for it instead of `gh run list` when checking a commit.

- `tests/unit/embeddings.cloud.test.ts` is excluded when `cloud/src/handlers/embeddings.js` is absent.
- `tests/unit/db-benchmark.test.ts` skips when `lowdb` is unavailable.
- `tests/unit/mimo-free.live.test.ts` is opt-in with `RUN_LIVE_TESTS=1`. The `*.real.test.ts` suites under `tests/translator/real/` opt in with `RUN_REAL=1` and have suite-specific credential requirements.

### Sandboxed runs

Agent sandboxes often cannot write outside the repo. These are the traps and their fixes:

- `cargo test` and `tauri dev` fail on `~/.cache/orlaya/cargo-target/.../.cargo-build-lock: Operation not permitted` (the target dir comes from `~/.cargo/config.toml`): set `CARGO_TARGET_DIR=$PWD/.cargo-target` and add `.cargo-target/` to `.git/info/exclude`.
- `tauri dev` reads the real `~/.orlaya` when `DATA_DIR` is unset; reads work but writes fail (`[sqljs] save failed: EPERM`). Point `DATA_DIR` at a workspace directory for sandboxed runs.
- `npx` can fail on the npm cache (`EPERM`); call the repo binaries directly: `./node_modules/.bin/vitest`, `./node_modules/.bin/tsc`.
- With local `.worktrees/` or `.cargo-target/` present, `eslint .` also lints those copies and their node_modules links: add `--ignore-pattern '.worktrees/**' --ignore-pattern '.cargo-target/**'` or lint only the changed files.
- `build/` holds bundled artifacts; `build/gateway/server/gateway.mjs` is one minified line. Read `src/` instead.

## Architecture

- Read [the routing engine guide](engine/AGENTS.md) before editing `engine/`.
- Read [the translation test guide](tests/translator/AGENTS.md) when working on translation tests.

### Chat request flow

The gateway acceptor (`src/server/main.ts`) applies the connection-level panel guard, stamps trusted peer headers, and replays h2c upgrades; `src/server/app.ts` runs the mimo-login proxy, the dashboard guard (`src/server/guard.ts`), the alias rewrites (`src/server/rewrites.ts`), and routes the request through the explicit registry in `src/server/routes/registry.ts`. Registry entries import the handler modules under `src/server/routes/api/**/route.ts`; handlers are plain `Request`/`Response` functions that use `jsonResponse` / `redirectResponse` from `src/server/response.ts` and `requestHeaders` / `requestCookies` from `src/server/context.ts`. A route such as `src/server/routes/api/v1/chat/completions/route.ts` calls `src/server/inference/handlers/chat.tsx` to parse the request, expand combos, and select accounts. `engine/handlers/chatCore.ts` detects the wire format, uses `engine/translator/` for request and response translation, and dispatches through `engine/executors/`. `engine/executors/default.tsx` provides the generic OpenAI-compatible transport. Chat returns SSE or JSON.

`src/server/inference/` orchestrates inference requests for the gateway; `engine/` is the provider-agnostic engine (also usable standalone). Cross that boundary consciously. Regenerate the registry with `node tools/generate-route-registry.mjs` after adding or removing route files.

### Translator engine (`engine/translator/`)
- Pivots through **OpenAI as the intermediate format**. A translator registered on an exact `source:target` pair (e.g. `claude:kiro`) runs as a **direct route**, skipping the lossy double-hop. Prefer a direct route for fragile pairs (thinking blocks, tool ids, non-base64 images, `is_error`).
- Translators **self-register** via `register(from, to, reqFn, resFn)` as an import side effect. Import each new translator in `engine/translator/index.ts`.
- Never hardcode role/block/model strings — use `engine/translator/schema/` and `engine/config/` constants. Config-driven and DRY is enforced by convention here.

### Provider registry (`engine/providers/registry/*`)
- Start with `engine/providers/REGISTRY_TEMPLATE.ts` and declare models on the provider entry in `engine/providers/registry/`. The model map exposed by `engine/config/providerModels.ts` is derived from those entries.
- Keep the generated static import list in `engine/providers/registry/index.ts` in sync when provider files are added or removed. The legacy `scripts/migrate-registry.mjs` and `scripts/injectDisplayToRegistry.mjs` migrate provider data in JavaScript files.
- Add a dedicated executor only when the provider needs behavior beyond the generic OpenAI-compatible transport.

### SQLite persistence

- The database lives at `<DATA_DIR>/db/data.sqlite`. The desktop shell sets `DATA_DIR` to the configured override and otherwise defaults to `~/.orlaya` on macOS and Linux and `%USERPROFILE%\.orlaya` on Windows. When `DATA_DIR` is unset, the gateway's own defaults in `src/lib/dataDir.ts` are `%APPDATA%\orlaya` on Windows and `~/.orlaya` elsewhere.
- `src/lib/db/driver.ts` tries optional `better-sqlite3`, `node:sqlite` (Node ≥22.5 — used by the packaged gateway), then `sql.js` as a fallback.
- New code should import from `@/lib/db/index.js`. The source entry is `src/lib/db/index.ts`, and `src/lib/localDb.ts` is a compatibility re-export. Repositories live under `src/lib/db/repos/`, the schema is in `src/lib/db/schema.ts`, and versioned migrations are in `src/lib/db/migrations/`.
- `src/lib/db/migrate.ts` can import older JSON state once from the active `DATA_DIR` when the database is fresh. Use config export/import to carry data over from an old-brand installation.
- Usage and request logs share the SQLite layer and follow `DATA_DIR`.

### RTK token saver (`engine/rtk/`)
RTK compresses tool results before upstream dispatch. It runs before translation for Cursor and generally after translation for other providers. Keep compression fail-open so requests can continue on error. RTK skips tool results marked `is_error` or `status:"error"` to preserve error details.

## Commit messages

**English only — subject and body.** Any non-English commit message will be rejected. This is a standing rule for this repository, not a per-task reminder: do not ask again, do not ask for confirmation, just write English.

- Conventional Commits: `type(scope): summary` — e.g. `fix(translator): …`, `feat(providers): …`.
- One logical unit per commit. Do not mix a UI copy change with an unrelated provider change, and do not amend across logical units.
- Git commands write only the commit message to git; the user-facing reply language follows the global AGENTS.md rule (Chinese unless asked otherwise).
- Never push automatically. Push only on an explicit user request.

## Code comments

**English only.** Every new or modified comment — file headers, docblocks/JSDoc, and inline `//` — is written in English. This **overrides** the Chinese-comment rule in the global `~/.agents/AGENTS.md` for this repository; the rest of that rule still applies (no meaningless comments, no trailing periods, don't delete existing comments unless the code/logic behind them changed, and never cite requirement/PRD/ADR identifiers in comments).

Existing non-English comments are left alone — this rule governs what you add or touch, not a repo-wide rewrite.

## Conventions & gotchas

- TypeScript (ESM) is the default for all project source. `src/`, `engine/`, and `tests/` are `.ts`/`.tsx`; new files must be TypeScript. A small set of runtime/bootstrap files stays JavaScript because Node or the browser loads them directly: the payload entry `custom-server.js` (kept in the payload root for shell compatibility), `public/sw.js`, `tools/asset.js`, and the two desktop `shim.js` files injected by Rust `include_str!`. Config/build scripts remain `.mjs`. `@/*` path alias → `src/*` (`tsconfig.json`).
- The gateway acceptor (`src/server/main.ts`) derives the client IP from the TCP socket and strips attacker-controlled `X-Forwarded-For` — trusting forwarding headers only from a loopback reverse proxy. The payload's `custom-server.js` is the CJS entry the shell spawns; it forwards to the bundled gateway. Preserve the peer-derivation contract when touching request/IP/rate-limit code.
- Security-sensitive env: `JWT_SECRET` (session cookie), `INITIAL_PASSWORD` (default `123456` — must override), `API_KEY_SECRET`, `MACHINE_ID_SALT`. Full env contract in `.env.example`.
- Binary/protobuf upstreams (kiro EventStream, cursor protobuf, commandcode NDJSON) don't round-trip through OpenAI — they're handled inside their own executor, not the translator.
- **Security-first on PRs**: Security is the top priority when reviewing or creating PRs. Audit authentication, credential/token storage & leaks, header manipulation (`X-Forwarded-For`), and SSRF risks before functional logic. Always include explicit security warnings/notes when reporting PR reviews or changes to the user.
- The dashboard pages live under `src/panel/pages/` and the Vite entry is `src/panel/main.tsx`; the gateway handler tree lives under `src/server/routes/`. Run `node tools/generate-route-registry.mjs` after adding or removing a route file and keep `src/server/routes/registry.ts` regenerated.
- Versioning: the user-visible product version starts from `0.1.0` with its source of truth in `desktop-tauri/package.json` (kept in sync with `tauri.conf.json`, `Cargo.toml`, `Cargo.lock`, and `src/shared/constants/config.ts` via `npm run release:check`; root `package.json` also starts at `0.1.0`). Releases are documented per version in `docs/release-notes/` (pending work goes in `docs/release-notes/unreleased.zh-CN.md`).
- **Deliberately dropped paths**: this repository removed these legacy/marketing files; do **not** re-add them — `src/proxy.tsx`, `src/instrumentation.ts`, `src/app/layout.tsx`, `src/app/page.ts`, `src/app/(dashboard)/layout.tsx`, the root `custom-server.js` monkey-patch entry (the payload ships its own CJS entry), `scripts/copy-standalone-assets.mjs`, the Bun packages and `build:bun` script, and the superseded regression suites `tests/unit/{dashboard-guard,custom-server-h2c,custom-server-page-post,custom-server-peer-headers,custom-server-start-guard,standalone-assets,route-cache-purge}.test.ts` (their coverage lives in `tests/unit/server-*.test.ts` and `tests/unit/route-registry.test.ts`), `CHANGELOG.md` (pending notes live in `docs/release-notes/unreleased.zh-CN.md`), `gitbook/` (legacy docs site), `skills/` (legacy agent skill docs), `images/` + `i18n/` (legacy README screenshots/translations — we keep the root `README.md` / `README.zh-CN.md`), `scripts/translate-readme.js` (which generated those translations), `src/app/landing/` (legacy marketing page — unreachable here: `/` redirects to `/dashboard` and nothing links to it; it also carried a second brand palette that conflicted with the dashboard tokens), and `src/app/(dashboard)/dashboard/basic-chat/` (legacy gateway self-test chat — its sidebar entry is commented out and the `/api/dashboard/chat/completions` endpoint it calls does not exist here). `.vscode/` is intentionally kept.
