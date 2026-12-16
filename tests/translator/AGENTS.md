# Translation Layer Tests

These tests cover wire-format translation and upstream request construction. Engine conventions are in [engine/AGENTS.md](../../engine/AGENTS.md).

## Translation pipeline

- `translateRequest` converts the client format to the upstream format. `translateResponse` converts upstream stream chunks to the client format.
- The registry in `engine/translator/index.ts` prefers an exact direction-specific translator, such as Claude → Kiro for requests or Kiro → Claude for responses. Other format pairs use OpenAI as the intermediate format. Equal formats skip format conversion, though request normalization and response tool-name restoration can still run.
- `engine/translator/formats.ts` defines the format IDs. The `engine/translator/schema/`, `engine/translator/concerns/`, and `engine/translator/formats/` directories contain shared wire constants, cross-format helpers, and per-format helpers.
- Bridge coverage should check thinking and reasoning, remote images, audio, non-text system blocks, tool choices, tool-result error flags, and tool IDs and indexes in parallel calls.

## Test layout

| File | Coverage |
|---|---|
| `matrix.ts` | Derives provider and model cases, aliases, target formats, strip rules, and upstream model IDs from the registry-backed config. |
| `coverage-all-models.test.ts` | Converts OpenAI requests for each provider group and checks configured image stripping. Groups with LLM models exercise those models. Groups with other model types exercise their available models. |
| `format-roundtrip.test.ts` | Checks tool IDs, system messages, and parallel tool calls through the bridge. |
| `claude-kiro-direct.test.ts` | Exercises the direct Claude/Kiro translation path. |
| `bugs-*.test.ts` | Captures provider- and format-specific regressions and known limitations. |
| `golden-*.test.ts` | Snapshots translated requests, streaming chunks, and upstream URL and header construction. |

Import `translateRequest` and `translateResponse` from the normal translator entry point. Its static imports register translators under Vitest. Some older tests also import `registerAll.ts`. New tests that use the entry point get registration through the same imports as the runtime.

## Running tests

Install the root and test dependencies as described in [AGENTS.md](../../AGENTS.md). Run these commands from the repo root. Vitest picks up `tests/vitest.config.ts` from the `tests/` directory.

```bash
cd tests
npx vitest run translator/
npx vitest run translator/bugs-openai-bridge.test.ts
```

Fixture tests run without live provider credentials. Suites matching `translator/real/*.real.test.ts` opt in with `RUN_REAL=1`. Check the selected file for its credentials, data directory, and running gateway requirements. Run the smoke suite from the `tests/` directory. It uses active connections from the database under `DATA_DIR` or `~/.orlaya`.

```bash
RUN_REAL=1 npx vitest run translator/real/smoke-providers.real.test.ts
```

`nvidia-thinking.e2e.test.ts` uses `RUN_E2E=1` and expects a running gateway.

## Adding coverage

- Model additions in `engine/providers/registry/` are picked up by `matrix.ts` through the derived model map. The matrix checks basic request conversion. Use targeted tests for model-specific transport selection or wire behavior.
- Test Kiro EventStream, Cursor protobuf, and CommandCode NDJSON through their executors. For providers with several wire formats, assert that the selected endpoint matches the translated payload.
- Use `it.fails(...)` for a confirmed, unfixed bug. Assert the desired behavior and include the relevant source location. An unexpectedly successful assertion fails the test. After fixing the bug, change it to a regular `it(...)` and rerun it.
- The executable assertions are the record of current expected failures. Run `rg -n 'it\.fails\(' tests/translator` from the repo root to find them.
