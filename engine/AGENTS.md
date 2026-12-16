# engine

Provider-agnostic engine for chat, images, embeddings, speech, search, and other gateway services. The chat path returns SSE or JSON in the client's format.

## Request lifecycle (chat)

1. The app-side chat handler resolves the provider and model before calling `handleChatCore` with `modelInfo`. Model parsing and resolution helpers live in `services/model.ts`.
2. `handlers/chatCore.ts` detects the client format and chooses an upstream format using the provider's transports and the model's supported formats. It calls `translateRequest` in `translator/index.ts` when native passthrough is inactive.
3. Request optimizers run before upstream dispatch. RTK runs before translation for Cursor to preserve tool results before they become user text. The later optimization stage also handles RTK, Headroom, and system-prompt injection.
4. `getExecutor(provider)` in `executors/index.ts` selects the upstream executor. `executor.execute()` sends the request. The handlers in `handlers/chatCore/` translate streaming chunks, return non-streaming JSON, or collect upstream SSE into JSON for a non-streaming client.
5. The app can supply a `RequestRecorder` to collect pending state, usage, and request details. Standalone callers may omit it.

## Directory map

- `config/` contains runtime constants such as `config/runtimeConfig.ts` and exposes provider and model maps derived from the registry.
- `providers/registry/` contains one entry per provider. `providers/index.ts` builds the transport, model, OAuth, and media maps. Capabilities and pricing live in `providers/`.
- `translator/` contains request and response translators, shared wire constants in `translator/schema/`, shared logic in `translator/concerns/`, and per-format helpers in `translator/formats/`. `translator/formats.ts` defines the format IDs.
- `executors/` contains upstream transport implementations. `executors/base.ts` defines `BaseExecutor` and `executors/default.tsx` supplies the generic implementation.
- `handlers/` contains the routing cores for each service and service-specific helpers.
- `rtk/` contains tool-output compressors and other request optimizers. `rtk/index.ts` compresses tool output in place, `rtk/filters/` holds per-tool filters, `rtk/headroom.ts` supports an external compression proxy, and `rtk/caveman.ts` and `rtk/ponytail.ts` inject system prompts.
- `transformer/` contains SSE adapters and stream-to-JSON conversion, including `transformer/responsesTransformer.tsx` and `transformer/streamToJsonConverter.tsx`.
- `services/` holds model resolution, combos, account fallback, token refresh, and usage logic. `shared/` holds cross-provider authentication and identity helpers. `utils/` holds request, stream, error, proxy, and protocol helpers.

## Conventions

- Use camelCase and reuse existing config and schema constants for models, roles, and block types.
- The translator uses an exact wire-format pair when a direct route is registered. Otherwise it uses OpenAI as the intermediate format. Prefer direct routes for pairs that can lose thinking blocks, remote images, tool IDs, or error flags through the bridge.
- Translators self-register through `register(from, to, reqFn, resFn)` when imported. Add a static import in `translator/index.ts` for each new translator.

## How to add

- **Provider.** Copy `providers/REGISTRY_TEMPLATE.ts` to a new TypeScript entry in `providers/registry/`. Declare models on that entry and keep the static imports and exported list in `providers/registry/index.ts` in sync. `config/providerModels.ts` exposes the derived model map.
- **Executor.** When the generic transport is insufficient, subclass `BaseExecutor`, override the methods the provider needs, and register it in `executors/index.ts`. Providers without a specialized executor use `DefaultExecutor`.
- **Translator.** Add a TypeScript module under `translator/request/` or `translator/response/`. Use the shared schema and helpers, call `register(...)`, and wire up its static import. See [translation test guidance](../tests/translator/AGENTS.md).

## Pitfalls

- Kiro EventStream, Cursor protobuf, and CommandCode NDJSON framing are handled by their executors. Exercise those wire formats through executor tests.
- Keep RTK and Headroom fail-open so compression errors allow the request to continue. RTK skips tool results marked `is_error` or `status:"error"` to preserve error details.
