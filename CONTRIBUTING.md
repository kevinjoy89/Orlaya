# Contributing to Orlaya

Thank you for your interest in **Orlaya**!

Orlaya is an experimental, personal-workflow-driven desktop AI gateway. Because core maintenance capacity is limited to a single maintainer, please read the maintenance boundaries and contribution paths below before opening an issue or pull request.

---

## Maintenance Boundaries

- **Core (Maintained by author)**:
  - Tauri v2 desktop shell (`desktop-tauri/src-tauri/`): window lifecycle, tray, single-instance guard, updater, and sidecar orchestration.
  - Local `/v1` gateway runtime (`src/server/`, `engine/handlers/`, `engine/executors/default.tsx`, `engine/translator/`).
  - Security & local persistence (`src/lib/db/`, `src/server/guard.ts`, `engine/dlp/`, encrypted config export/import).
  - Build, packaging, and CI verification (`tools/`, `.github/workflows/`).
- **Community-Friendly Adapters (Best-effort)**:
  - Individual provider catalog entries (`engine/providers/registry/`) and provider-specific executors (`engine/executors/`).
  - Third-party quota / check-in adapters and browser-session linkers (`src/panel/pages/dashboard/usage/components/ProviderLimits/`, `src/server/routes/api/usage/`).
  - Read-only local agent quota readers (`desktop-tauri/src-tauri/src/local_agent_quota/`).
  - Platform packaging fixes, i18n dictionary updates (`public/i18n/literals/`), and documentation.

> **Note on third-party breakage**: Upstream sites, private endpoints, and local agent storage formats change frequently. Issues reporting broken third-party adapters without an accompanying PR may remain open or unmaintained.

---

## Repository Layout

```text
Orlaya/
├── src/              # Gateway runtime, API route handlers, React dashboard console
├── engine/           # Provider-agnostic routing, translation, executors, DLP
├── desktop-tauri/    # Tauri v2 Rust shell and sidecar staging/verification scripts
├── public/i18n/      # Runtime UI translation dictionaries (zh-CN, zh-TW)
├── tests/            # Independent Vitest suite + regression baseline
├── tools/            # Route registry generator, payload builder, Node sidecar pin tools
└── docs/             # ADRs, design notes, and release notes
```

---

## Common Contribution Paths

### 1. Adding or Fixing a Provider Adapter

1. Start from `engine/providers/REGISTRY_TEMPLATE.ts` and add or update the entry under `engine/providers/registry/`.
2. Keep the static import list in `engine/providers/registry/index.ts` in sync when adding or removing registry files.
3. Rely on `engine/executors/default.tsx` whenever the provider uses standard OpenAI-compatible or Anthropic-compatible transport. Only add a dedicated executor under `engine/executors/` when custom wire behavior is strictly necessary.
4. Add unit tests under `tests/unit/` covering request/response edge cases and ensuring secrets are never echoed in logs or errors.

### 2. Adding or Fixing a Local Agent / Quota Adapter

1. Rust local agent readers live under `desktop-tauri/src-tauri/src/local_agent_quota/`.
2. Keep local file inspection strictly read-only, scoped to explicit expected paths, and never persist third-party raw credentials to disk outside the protected database/keychain flows.
3. For browser-session or check-in adapters, do **not** submit changes that bypass CAPTCHAs, WAF challenges, or anti-bot protections.

### 3. Updating UI Strings & Routes

- **i18n dictionaries**: Every user-visible English string in `src/` must have matching keys in both `public/i18n/literals/zh-CN.json` and `public/i18n/literals/zh-TW.json` (`tests/unit/i18n-coverage-gate.test.ts` and `tests/unit/zh-tw-traditional-purity.test.ts` enforce coverage and glyph purity).
- **API routes**: After adding or removing any `route.ts` / `route.tsx` under `src/server/routes/`, regenerate the route registry:
  ```bash
  node tools/generate-route-registry.mjs
  ```

---

## Local Development & Verification

Prerequisites: Node.js 22.12+ (Node.js 26 LTS recommended) with **npm 11+**, plus a stable Rust toolchain for `desktop-tauri/`.

```bash
# 1. Install dependencies
npm install
npm --prefix desktop-tauri install

# 2. Typecheck & lint
npx tsc --noEmit
npx eslint .

# 3. Run the Vitest regression gate
(cd tests && npm install && npx vitest run --reporter=json --outputFile=../test-results.json)
node tests/__baseline__/verify-no-regression.mjs test-results.json

# 4. Verify desktop shell scripts and build gateway payload
npm --prefix desktop-tauri run verify:guard
npm --prefix desktop-tauri run verify:shell
npm --prefix desktop-tauri run verify:updater-shim
npm --prefix desktop-tauri run gateway:build
```

---

## Code & Commit Conventions

- **Commit messages (English only)**: Follow Conventional Commits (`feat(scope): summary`, `fix(scope): summary`, `docs(scope): summary`, `chore(scope): summary`). Keep commits focused on one logical unit.
- **Code comments (English only)**: Write all new or modified comments/docblocks in English without trailing periods. Do not cite internal ticket/PRD/ADR IDs in code comments.
- **Security first**: Audit SSRF protections, loopback/guard boundaries, and credential handling whenever touching server routes or desktop IPC.
