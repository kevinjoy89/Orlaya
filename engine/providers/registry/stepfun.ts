// StepFun (阶跃星辰, api.stepfun.com) — Token Plan subscription lane.
// One Step API Key serves two billing channels: the pay-as-you-go /v1 surface
// and the Step Plan surface that draws down plan Credit. This entry pins the
// Step Plan channel (the quota tracker reads the same channel, so the usage
// card and the actual spend stay consistent):
//   POST /step_plan/v1/chat/completions  OpenAI Chat Completions
//   POST /step_plan/v1/messages          Anthropic Messages (Bearer)
//   GET  /step_plan/v1/usage             plan Credit snapshot (doubles as the
//                                        key validator — checked without spend)
// Responses API is documented on the ordinary /v1 surface only, so Responses
// clients fall back to the translated Chat Completions route.
//
// Credit accounting: 1 CNY = 1,000,000 Credit (organization credits doc).
export default {
  id: "stepfun",
  priority: 70,
  alias: "stepfun",
  aliases: [
    "step",
    "step-fun",
  ],
  // No uiAlias: the model chip must read stepfun/<id>, matching how combos,
  // logs and the merged custom-provider prefix spell this provider
  display: {
    name: "StepFun",
    icon: "bolt",
    color: "#0052D9",
    textIcon: "SF",
    website: "https://platform.stepfun.com",
    notice: {
      apiKeyUrl: "https://platform.stepfun.com/interface-key",
    },
  },
  category: "apikey",
  transport: {
    baseUrl: "https://api.stepfun.com/step_plan/v1/chat/completions",
    validateUrl: "https://api.stepfun.com/step_plan/v1/usage",
    auth: { combined: true, header: "Authorization", scheme: "bearer" },
  },
  transports: [
    {
      format: "openai",
      baseUrl: "https://api.stepfun.com/step_plan/v1/chat/completions",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
    {
      format: "claude",
      baseUrl: "https://api.stepfun.com/step_plan/v1/messages",
      auth: { combined: true, header: "Authorization", scheme: "bearer" },
    },
  ],
  // step-5-preview: low/medium/high (server maps xhigh/max to high);
  // step-3.5-flash-2603 accepts low/high; the union is the UI choice set.
  thinkingConfig: {
    options: ["auto", "low", "medium", "high"],
    defaultMode: "auto",
  },
  models: [
    { id: "step-5-preview", name: "Step 5 Preview", supportedFormats: ["openai", "claude"] },
    { id: "step-3.7-flash", name: "Step 3.7 Flash", supportedFormats: ["openai", "claude"] },
    { id: "step-3.5-flash-2603", name: "Step 3.5 Flash 2603", supportedFormats: ["openai", "claude"] },
    { id: "step-3.5-flash", name: "Step 3.5 Flash", supportedFormats: ["openai", "claude"] },
    // Plan-channel-only router between step-5-preview and step-3.7-flash
    { id: "step-router-v1", name: "Step Router V1", supportedFormats: ["openai", "claude"] },
  ],
  features: {
    usage: true,
    usageApikey: true,
  },
};
