// Eagerly import every translator so register() side-effects run under ESM/vitest.
// translator/index.js uses require() (bundler-only) which no-ops in vitest → import directly.
import "../../engine/translator/request/claude-to-openai.js";
import "../../engine/translator/request/openai-to-claude.js";
import "../../engine/translator/request/gemini-to-openai.js";
import "../../engine/translator/request/openai-to-gemini.js";
import "../../engine/translator/request/openai-to-vertex.js";
import "../../engine/translator/request/antigravity-to-openai.js";
import "../../engine/translator/request/openai-responses.js";
import "../../engine/translator/request/openai-to-kiro.js";
import "../../engine/translator/request/openai-to-cursor.js";
import "../../engine/translator/request/openai-to-ollama.js";
import "../../engine/translator/request/openai-to-commandcode.js";
import "../../engine/translator/request/claude-to-kiro.js";
import "../../engine/translator/response/claude-to-openai.js";
import "../../engine/translator/response/openai-to-claude.js";
import "../../engine/translator/response/gemini-to-openai.js";
import "../../engine/translator/response/openai-to-antigravity.js";
import "../../engine/translator/response/openai-responses.js";
import "../../engine/translator/response/kiro-to-openai.js";
import "../../engine/translator/response/cursor-to-openai.js";
import "../../engine/translator/response/ollama-to-openai.js";
import "../../engine/translator/response/commandcode-to-openai.js";
import "../../engine/translator/response/kiro-to-claude.js";
