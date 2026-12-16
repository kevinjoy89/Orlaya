// Shared guard for client-controlled model IDs interpolated into provider URL
// paths. Mirrors the sttCore/huggingface semantics: a model may contain single
// slashes ("fal-ai/flux"), but must never traverse (".."), double-slash ("//")
// or inject a query/fragment ("?"/"#") into the built URL.

export function assertSafeModelId(model: string, provider: string): void {
  if (model.includes("..") || model.includes("//") || /[?#]/.test(model)) {
    throw new Error(`${provider}: invalid model ID "${model}"`);
  }
}
