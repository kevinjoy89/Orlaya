import { useState } from "react";
import PropTypes from "prop-types";
import { translate } from "@/i18n/runtime";
import { Button, Modal } from "@/shared/components";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { planBulkAdd } from "@/shared/utils/bulkAdd";

const BULK_PLACEHOLDER = `name1|sk-key1\nname2|sk-key2\nsk-key-only-auto-named`;

export default function AddApiKeyModal({ isOpen, provider, providerName, isCompatible, isAnthropic, authType, authHint, website, proxyPools, error, existingNames, onSave, onBulkDone, onClose }: any) {
  const NONE_PROXY_POOL_VALUE = "__none__";
  const isOllamaLocal = provider === "ollama-local";
  const isCookie = authType === "cookie";
  const isXaiApiKey = provider === "xai" && !isCookie;
  const credentialLabel = isCookie ? "Cookie Value" : provider === "qoder" || provider === "qoder-cn" ? "Personal Access Token (PAT)" : "API Key";
  const credentialPlaceholder = isCookie
    ? (provider === "grok-web" ? "sso=xxxxx... or just the raw value" : "eyJhbGciOi...")
    : (isXaiApiKey ? "xai-..." : provider === "qoder" || provider === "qoder-cn" ? "pt-..." : "");

  const isAzure = provider === "azure";
  const isCloudflareAi = provider === "cloudflare-ai";
  const isShareLlm = provider === "sharellm";
  const isXingchiapi = provider === "xingchiapi";
  const isOpenMinds = provider === "openminds";
  const isSub2ApiSession = isXingchiapi || isOpenMinds;
  const hasDashboardAccessToken = isShareLlm || isSub2ApiSession;
  // Capability, not identity: gating this on `provider === "bedrock"` left bedrock-xai with no
  // way to enter a profile at all, which is the same mistake as hardcoding the API-key exemption.
  const usesAwsCredentialForm =
    AI_PROVIDERS?.[provider]?.credentialForm === "aws";
  // Registry-declared: names the providerSpecificData field that stands in for an API key, so
  // a provider whose credential lives outside the key field can be saved without one.
  const apiKeyOptionalWith = AI_PROVIDERS?.[provider]?.apiKeyOptionalWith || null;
  const providerRegions = AI_PROVIDERS?.[provider]?.regions || null;
  const defaultRegion = AI_PROVIDERS?.[provider]?.defaultRegion || providerRegions?.[0]?.id || "";

  const [formData, setFormData] = useState({
    name: "",
    apiKey: "",
    defaultModel: "",
    priority: 1,
    proxyPoolId: NONE_PROXY_POOL_VALUE,
    ollamaHostUrl: "",
  });
  const [azureData, setAzureData] = useState({
    azureEndpoint: "",
    apiVersion: "2024-10-01-preview",
    deployment: "",
    organization: "",
  });
  const [cloudflareData, setCloudflareData] = useState({ accountId: "" });
  const [shareLlmAccessToken, setShareLlmAccessToken] = useState("");
  const [bedrockData, setBedrockData] = useState({
    profile: "",
    region: "",
    accessKeyId: "",
    sessionToken: "",
  });
  const [region, setRegion] = useState(defaultRegion);
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);
  const [saving, setSaving] = useState(false);
  const bulkPlaceholder = isCloudflareAi
    ? `name1|sk-key1|acc123456\nname2|sk-key2|def789012\nsk-key-only-auto-named`
    : provider === "qoder" || provider === "qoder-cn"
      ? `name1|pt-xxxxx\nname2|pt-yyyyy\npt-only-auto-named`
      : BULK_PLACEHOLDER;

  const [mode, setMode] = useState("single"); // "single" | "bulk"
  const [bulkText, setBulkText] = useState("");
  const [bulkResult, setBulkResult] = useState(null); // { success, failed }
  const [showKey, setShowKey] = useState(false);

  const buildProviderSpecificData = () => {
    if (isOllamaLocal && formData.ollamaHostUrl.trim()) {
      return { baseUrl: formData.ollamaHostUrl.trim() };
    }
    if (isAzure) {
      return {
        azureEndpoint: azureData.azureEndpoint,
        apiVersion: azureData.apiVersion,
        deployment: azureData.deployment,
        organization: azureData.organization,
      };
    }
    if (isCloudflareAi) {
      return { accountId: cloudflareData.accountId };
    }
    if (hasDashboardAccessToken && shareLlmAccessToken.trim()) {
      return { accessToken: shareLlmAccessToken.trim() };
    }
    if (usesAwsCredentialForm) {
      // Only send what the user filled in: an empty `profile` would otherwise select profile
      // mode and shadow static keys, since detectCredentialMode prefers a profile.
      const data = {};
      if (bedrockData.profile.trim()) (data as any).profile = bedrockData.profile.trim();
      if (bedrockData.region.trim()) (data as any).region = bedrockData.region.trim();
      if (bedrockData.accessKeyId.trim()) (data as any).accessKeyId = bedrockData.accessKeyId.trim();
      if (bedrockData.sessionToken.trim()) (data as any).sessionToken = bedrockData.sessionToken.trim();
      return Object.keys(data).length ? data : undefined;
    }
    if (providerRegions && region) {
      return { region };
    }
    return undefined;
  };

  // One place decides whether the credential requirement is met. The button's disabled state and
  // handleSubmit's early return both read it; encoding the rule twice is what let Save look
  // clickable while silently doing nothing for profile-only Bedrock connections.
  const apiKeySatisfied = () => {
    const psd = buildProviderSpecificData();
    if (apiKeyOptionalWith && psd?.[apiKeyOptionalWith]) return true;
    // AWS static keys are a pair: a secret alone saves a connection that can never sign.
    if (usesAwsCredentialForm) return !!formData.apiKey && !!(psd as any)?.accessKeyId;
    return !!formData.apiKey;
  };

  const handleValidate = async () => {
    setValidating(true);
    try {
      const res = await fetch("/api/providers/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ provider, apiKey: formData.apiKey, providerSpecificData: buildProviderSpecificData() }),
      });
      const data = await res.json();
      setValidationResult(data.valid ? "success" : "failed");
    } catch {
      setValidationResult("failed");
    } finally {
      setValidating(false);
    }
  };

  const handleSubmit = async () => {
    if (!provider) return;
    if (!isOllamaLocal && !apiKeySatisfied()) return;
    if (!isOllamaLocal) {
      // Non-ollama providers require a name
      if (!formData.name) return;
    }
    if (isCompatible && !formData.defaultModel.trim()) return;

    setSaving(true);
    try {
      let isValid = false;
      try {
        setValidating(true);
        setValidationResult(null);
        const res = await fetch("/api/providers/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ provider, apiKey: formData.apiKey, providerSpecificData: buildProviderSpecificData() }),
        });
        const data = await res.json();
        isValid = !!data.valid;
        setValidationResult(isValid ? "success" : "failed");
      } catch {
        setValidationResult("failed");
      } finally {
        setValidating(false);
      }

      await onSave({
        name: formData.name || (isOllamaLocal ? "Ollama Local" : ""),
        apiKey: formData.apiKey,
        defaultModel: isCompatible ? formData.defaultModel.trim() : undefined,
        priority: formData.priority,
        proxyPoolId: formData.proxyPoolId === NONE_PROXY_POOL_VALUE ? null : formData.proxyPoolId,
        testStatus: isValid ? "active" : "unknown",
        providerSpecificData: buildProviderSpecificData()
      });
    } finally {
      setSaving(false);
    }
  };

  const handleBulkSubmit = async () => {
    const lines = bulkText.split("\n");
    if (!lines.length) return;
    // Plan collision-free names against existing connections so a generated
    // "Key N" never matches a saved name (which the backend would upsert /
    // overwrite instead of inserting). See bulkAdd.js for the full rationale.
    const plan = planBulkAdd(lines, existingNames, { isCloudflareAi });
    if (!plan.length) return;
    setSaving(true);
    setBulkResult(null);
    let success = 0;
    let failed = 0;
    for (const entry of plan) {
      try {
        // Validate each key before saving so bulk-added connections get a
        // real status (active/unknown) like single adds, instead of a
        // hardcoded "unknown" that never flips until a manual test.
        let isValid = false;
        try {
          const vres = await fetch("/api/providers/validate", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ provider, apiKey: entry.apiKey }),
          });
          const vdata = await vres.json().catch(() => ({}));
          isValid = !!vdata.valid;
        } catch {
          isValid = false;
        }
        const res = await fetch("/api/providers", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            provider,
            apiKey: entry.apiKey,
            name: entry.name,
            priority: 1,
            testStatus: isValid ? "active" : "unknown",
            ...(entry.providerSpecificData ? { providerSpecificData: entry.providerSpecificData } : {}),
          }),
        });
        if (res.ok) success++;
        else failed++;
      } catch {
        failed++;
      }
    }
    setSaving(false);
    setBulkResult({ success, failed });
    if (success > 0 && onBulkDone) onBulkDone();
  };

  if (!provider) return null;

  const footerHint = (
    <span className="pa-modal-note mr-auto">
      <span className="material-symbols-outlined">lock</span>
      {translate("Stored in the local database")}
    </span>
  );

  return (
    <Modal
      isOpen={isOpen}
      title={translate(`Add ${providerName || provider} ${credentialLabel}`)}
      subtitle={translate("Add a new connection credential for this provider")}
      icon="key"
      className="pa-modal"
      onClose={onClose}
      footer={mode === "bulk" ? (
        <>
          {footerHint}
          <Button variant="ghost" size="sm" onClick={onClose}>{translate("Cancel")}</Button>
          <Button size="sm" onClick={handleBulkSubmit} disabled={saving || !bulkText.trim()}>
            {saving ? translate("Adding...") : translate("Add All Keys")}
          </Button>
        </>
      ) : (
        <>
          {footerHint}
          <Button variant="ghost" size="sm" onClick={onClose}>{translate("Cancel")}</Button>
          <Button
            size="sm"
            onClick={handleSubmit}
            disabled={saving || (!isOllamaLocal && (!formData.name || !apiKeySatisfied())) || (isCompatible && !formData.defaultModel.trim()) || (isAzure && (!azureData.azureEndpoint || !azureData.deployment || !azureData.organization)) || (isCloudflareAi && !cloudflareData.accountId)}
          >
            {saving ? translate("Saving...") : translate("Save")}
          </Button>
        </>
      )}
    >
      <div className={mode === "single" ? "pa-form-grid" : "flex flex-col gap-4"}>
        {/* Mode switcher. Hidden for AWS credentials: bulk lines carry only a key, so a
            Bedrock entry would be saved with no access key id or profile and never work. */}
        {!usesAwsCredentialForm && (
          <div className="pa-mode-switch pa-full">
            <button
              type="button"
              className={mode === "single" ? "is-on" : ""}
              onClick={() => { setMode("single"); setBulkResult(null); }}
            >
              <span className="material-symbols-outlined">key</span>
              {translate("Single")}
            </button>
            <button
              type="button"
              className={mode === "bulk" ? "is-on" : ""}
              onClick={() => { setMode("bulk"); setBulkResult(null); }}
            >
              <span className="material-symbols-outlined">playlist_add</span>
              {translate("Bulk Add")}
            </button>
          </div>
        )}

        {mode === "bulk" && (
          <div className="flex flex-col gap-3">
            <div className="pa-callout">
              <span className="material-symbols-outlined">format_list_bulleted</span>
              <span>
                <span className="pa-callout-title">{translate("One credential per line")}</span>
                <span className="pa-callout-desc">
                  {isCloudflareAi
                    ? <><code>name|apiKey|accountId</code> {translate("or just")} <code>apiKey</code> {translate("(auto-named by index)")}</>
                    : provider === "qoder" || provider === "qoder-cn"
                      ? <><code>name|pt-...</code> {translate("or just")} <code>pt-...</code> {translate("(auto-named by index)")}</>
                      : <><code>name|apiKey</code> {translate("or just")} <code>apiKey</code> {translate("(auto-named by index)")}</>
                  }
                </span>
              </span>
            </div>
            <textarea
              className="custom-scrollbar w-full resize-y"
              placeholder={bulkPlaceholder}
              value={bulkText}
              onChange={(e) => setBulkText(e.target.value)}
              spellCheck={false}
            />
            {bulkResult && (
              <span className={`pa-test-status ${bulkResult.failed > 0 ? "is-warn" : "is-ok"}`}>
                <span className="material-symbols-outlined">
                  {bulkResult.failed > 0 ? "warning" : "check_circle"}
                </span>
                {translate("Added")}: {bulkResult.success}
                {bulkResult.failed > 0 ? ` · ${translate("Failed")}: ${bulkResult.failed}` : ""}
              </span>
            )}
          </div>
        )}

        {mode === "single" && (<>
        <div className="pa-full flex flex-col">
          <span className="pa-field-label">{translate("Name")}</span>
          <input
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            placeholder={isOllamaLocal ? "Ollama Local" : translate("Production Key")}
            autoComplete="off"
          />
        </div>
        {isOllamaLocal && (
          <div className="pa-full flex flex-col">
            <span className="pa-field-label">{translate("Ollama Host URL")}</span>
            <div className="pa-input-wrap">
              <input
                value={formData.ollamaHostUrl}
                onChange={(e) => setFormData({ ...formData, ollamaHostUrl: e.target.value })}
                placeholder="http://localhost:11434"
                autoComplete="off"
                spellCheck={false}
              />
              <button
                type="button"
                onClick={handleValidate}
                disabled={validating || saving}
                className="pa-inside-btn"
              >
                {validating ? translate("Checking...") : translate("Check")}
              </button>
            </div>
          </div>
        )}
        {!isOllamaLocal && (
          <div className="pa-full flex flex-col gap-1.5">
            <span className="pa-field-label">{credentialLabel}</span>
            <div className="pa-input-wrap">
              <input
                type={isCookie || showKey ? "text" : "password"}
                value={formData.apiKey}
                onChange={(e) => setFormData({ ...formData, apiKey: e.target.value })}
                placeholder={credentialPlaceholder}
                autoComplete="off"
                spellCheck={false}
              />
              {!isCookie && (
                <button
                  type="button"
                  onClick={() => setShowKey(!showKey)}
                  aria-label={showKey ? translate("Hide key") : translate("Show key")}
                  className="pa-icon-btn"
                >
                  <span className="material-symbols-outlined">
                    {showKey ? "visibility_off" : "visibility"}
                  </span>
                </button>
              )}
              <button
                type="button"
                onClick={handleValidate}
                disabled={!apiKeySatisfied() || validating || saving}
                className="pa-inside-btn"
              >
                {validating ? translate("Checking...") : translate("Check")}
              </button>
            </div>
            {validationResult && (
              <span className={`pa-test-status ${validationResult === "success" ? "is-ok" : "is-error"}`}>
                <span className="material-symbols-outlined">
                  {validationResult === "success" ? "check_circle" : "cancel"}
                </span>
                {validationResult === "success" ? translate("Key verified") : translate("Validation failed")}
              </span>
            )}
          </div>
        )}
        {isXaiApiKey && (
          <div className="pa-callout pa-full">
            <span className="material-symbols-outlined">info</span>
            <span className="pa-callout-desc">
              {translate("Use a direct xAI API key from console.x.ai — separate from Grok Build OAuth.")}
            </span>
          </div>
        )}
        {isCookie && authHint && (
          <div className="pa-callout pa-full">
            <span className="material-symbols-outlined">cookie</span>
            <span className="pa-callout-desc">
              {authHint}
              {website && (
                <>
                  {" "}
                  <a href={website} target="_blank" rel="noopener noreferrer">
                    {translate("Open")} {website.replace(/^https?:\/\//, "")}
                  </a>
                </>
              )}
            </span>
          </div>
        )}
        {providerRegions && (
          <div className="pa-full flex flex-col">
            <span className="pa-field-label">{translate("Region")}</span>
            <select
              className="pa-select"
              value={region}
              onChange={(e) => setRegion(e.target.value)}
            >
              {providerRegions.map((r) => (
                <option key={r.id} value={r.id}>{r.label}</option>
              ))}
            </select>
          </div>
        )}
        {isCompatible && (
          <div className="pa-full flex flex-col">
            <span className="pa-field-label">{translate("Default Model")}</span>
            <input
              value={formData.defaultModel}
              onChange={(e) => setFormData({ ...formData, defaultModel: e.target.value })}
              placeholder={isAnthropic ? "claude-3-5-sonnet-latest" : "gpt-4o-mini"}
              autoComplete="off"
              spellCheck={false}
            />
            <span className="pa-hint">
              {translate("Saved as this connection's default model, passed through exactly as typed")}
            </span>
          </div>
        )}
        {isOllamaLocal && (
          <div className="pa-callout pa-full">
            <span className="material-symbols-outlined">dns</span>
            <span className="pa-callout-desc">
              {translate("Leave blank to use")} <code>http://localhost:11434</code>. {translate("For remote Ollama, enter the full host URL (e.g.")} <code>http://192.168.1.10:11434</code>).
            </span>
          </div>
        )}
        {isOllamaLocal && validationResult && (
          <span className={`pa-test-status pa-full ${validationResult === "success" ? "is-ok" : "is-error"}`}>
            <span className="material-symbols-outlined">
              {validationResult === "success" ? "check_circle" : "cancel"}
            </span>
            {validationResult === "success" ? translate("Host reachable") : translate("Host unreachable")}
          </span>
        )}
        {error && (
          <div className="pa-callout is-danger pa-full">
            <span className="material-symbols-outlined">error</span>
            <span className="pa-callout-desc">{error}</span>
          </div>
        )}
        {hasDashboardAccessToken && (
          <div className="pa-subpanel pa-full">
            <div className="pa-subpanel-title">
              <span className="material-symbols-outlined">account_balance_wallet</span>
              {translate("Wallet Balance (Optional)")}
            </div>
            <div className="flex flex-col">
              <span className="pa-field-label">{translate("Access Token")}</span>
              <input
                type="password"
                value={shareLlmAccessToken}
                onChange={(e) => setShareLlmAccessToken(e.target.value)}
                placeholder={
                  isSub2ApiSession
                    ? translate("Optional: dashboard JWT from browser localStorage (eyJ...)")
                    : translate("Optional: from Profile -> Security -> Access Token")
                }
              />
            </div>
            <span className="pa-hint">
              {isOpenMinds
                ? translate("Used to view quota and run daily check-in (can also be linked from the quota page)")
                : isXingchiapi
                  ? translate("Used to view weekly quota and run daily check-in (can also be linked from the quota page)")
                  : translate("Only needed to view your ShareLLM wallet balance on the quota page")}
            </span>
          </div>
        )}
        {isCloudflareAi && (
          <div className="pa-subpanel pa-full">
            <div className="pa-subpanel-title">
              <span className="material-symbols-outlined">cloud</span>
              {translate("Cloudflare Workers AI")}
            </div>
            <div className="flex flex-col">
              <span className="pa-field-label">{translate("Account ID")}</span>
              <input
                value={cloudflareData.accountId}
                onChange={(e) => setCloudflareData({ ...cloudflareData, accountId: e.target.value })}
                placeholder="abc123def456..."
              />
            </div>
            <span className="pa-hint">
              {translate("Find your Account ID in the right sidebar of")}{" "}
              <a href="https://dash.cloudflare.com" target="_blank" rel="noopener noreferrer">dash.cloudflare.com</a>
            </span>
          </div>
        )}
        {usesAwsCredentialForm && (
          <div className="pa-subpanel pa-full">
            <div className="pa-subpanel-title">
              <span className="material-symbols-outlined">cloud</span>
              {translate("AWS Bedrock credentials")}
            </div>
            <div className="pa-form-grid">
              <div className="pa-half flex flex-col">
                <span className="pa-field-label">{translate("AWS Profile (SSO — recommended)")}</span>
                <input
                  value={bedrockData.profile}
                  onChange={(e) => setBedrockData({ ...bedrockData, profile: e.target.value })}
                  placeholder="my-sso-profile"
                />
              </div>
              <div className="pa-half flex flex-col">
                <span className="pa-field-label">{translate("Region")}</span>
                <input
                  value={bedrockData.region}
                  onChange={(e) => setBedrockData({ ...bedrockData, region: e.target.value })}
                  placeholder="us-east-1"
                />
              </div>
            </div>
            <span className="pa-hint">
              {translate("Set a profile from")} <code>~/.aws/config</code>{" "}
              {translate("and leave the API key empty, then run")}{" "}
              <code>aws sso login --profile {bedrockData.profile || "my-sso-profile"}</code>.{" "}
              {translate("Credentials refresh automatically")}.
            </span>
            <div className="pa-form-grid">
              <div className="pa-half flex flex-col">
                <span className="pa-field-label">{translate("Access Key ID (only for static keys)")}</span>
                <input
                  value={bedrockData.accessKeyId}
                  onChange={(e) => setBedrockData({ ...bedrockData, accessKeyId: e.target.value })}
                  placeholder="AKIA..."
                />
              </div>
              <div className="pa-half flex flex-col">
                <span className="pa-field-label">{translate("Session Token (only for temporary ASIA… keys)")}</span>
                <input
                  type="password"
                  value={bedrockData.sessionToken}
                  onChange={(e) => setBedrockData({ ...bedrockData, sessionToken: e.target.value })}
                  placeholder="FwoGZXIvYXdz..."
                />
              </div>
            </div>
            <span className="pa-hint">
              {translate("For static keys instead: put the AWS")} <strong>{translate("secret")}</strong>{" "}
              {translate("access key in the API Key field above and the access key id here. A profile, if set, takes precedence.")}
            </span>
          </div>
        )}
        {isAzure && (
          <div className="pa-subpanel pa-full">
            <div className="pa-subpanel-title">
              <span className="material-symbols-outlined">cloud</span>
              {translate("Azure OpenAI configuration")}
            </div>
            <div className="pa-form-grid">
              <div className="pa-full flex flex-col">
                <span className="pa-field-label">{translate("Azure Endpoint")}</span>
                <input
                  value={azureData.azureEndpoint}
                  onChange={(e) => setAzureData({ ...azureData, azureEndpoint: e.target.value })}
                  placeholder="https://your-resource.openai.azure.com"
                />
              </div>
              <div className="pa-half flex flex-col">
                <span className="pa-field-label">{translate("Deployment Name")}</span>
                <input
                  value={azureData.deployment}
                  onChange={(e) => setAzureData({ ...azureData, deployment: e.target.value })}
                  placeholder="gpt-4"
                />
              </div>
              <div className="pa-half flex flex-col">
                <span className="pa-field-label">{translate("API Version")}</span>
                <input
                  value={azureData.apiVersion}
                  onChange={(e) => setAzureData({ ...azureData, apiVersion: e.target.value })}
                  placeholder="2024-10-01-preview"
                />
              </div>
              <div className="pa-full flex flex-col">
                <span className="pa-field-label">{translate("Organization")}</span>
                <input
                  value={azureData.organization}
                  onChange={(e) => setAzureData({ ...azureData, organization: e.target.value })}
                  placeholder={translate("Organization ID")}
                />
              </div>
            </div>
          </div>
        )}

        <div className="pa-half flex flex-col">
          <span className="pa-field-label">{translate("Priority")}</span>
          <div className="pa-stepper">
            <button
              type="button"
              onClick={() => setFormData({ ...formData, priority: Math.max(1, formData.priority - 1) })}
              aria-label={translate("Decrease priority")}
            >
              <span className="material-symbols-outlined">remove</span>
            </button>
            <span>{formData.priority}</span>
            <button
              type="button"
              onClick={() => setFormData({ ...formData, priority: formData.priority + 1 })}
              aria-label={translate("Increase priority")}
            >
              <span className="material-symbols-outlined">add</span>
            </button>
          </div>
          <span className="pa-hint">{translate("Lower values are used first")}</span>
        </div>

        <div className="pa-half flex flex-col">
          <span className="pa-field-label">{translate("Proxy Pool")}</span>
          <select
            className="pa-select"
            value={formData.proxyPoolId}
            onChange={(e) => setFormData({ ...formData, proxyPoolId: e.target.value })}
            disabled={(proxyPools || []).length === 0}
          >
            <option value={NONE_PROXY_POOL_VALUE}>{translate("None")}</option>
            {(proxyPools || []).map((pool) => (
              <option key={pool.id} value={pool.id}>{pool.name}</option>
            ))}
          </select>
          <span className="pa-hint">
            {(proxyPools || []).length === 0
              ? translate("No active proxy pool yet — create one under Proxy Pools first")
              : translate("Traffic from this key is routed through the selected pool")}
          </span>
        </div>

        <div className="pa-callout pa-full">
          <span className="material-symbols-outlined">shield</span>
          <span className="pa-callout-desc">
            {translate(
              "Keys stay in the local database. Anyone holding one can spend your provider quota, so keep it private."
            )}
          </span>
        </div>
        </>)}
      </div>
    </Modal>
  );
}

AddApiKeyModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  provider: PropTypes.string,
  providerName: PropTypes.string,
  isCompatible: PropTypes.bool,
  isAnthropic: PropTypes.bool,
  authType: PropTypes.string,
  authHint: PropTypes.string,
  website: PropTypes.string,
  proxyPools: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
  })),
  error: PropTypes.string,
  existingNames: PropTypes.arrayOf(PropTypes.string),
  onSave: PropTypes.func.isRequired,
  onBulkDone: PropTypes.func,
  onClose: PropTypes.func.isRequired,
};
