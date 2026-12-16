import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import Modal from "@/shared/components/Modal";
import Input from "@/shared/components/Input";
import Button from "@/shared/components/Button";
import { isOpenAICompatibleProvider, isAnthropicCompatibleProvider, AI_PROVIDERS } from "@/shared/constants/providers";
import { translate } from "@/i18n/runtime";
import Select from "@/shared/components/Select";

export default function EditConnectionModal({ isOpen, connection, proxyPools, onSave, onClose }: any) {
  const [formData, setFormData] = useState({
    name: "",
    priority: 1,
    apiKey: "",
  });
  const [azureData, setAzureData] = useState({
    azureEndpoint: "",
    apiVersion: "2024-10-01-preview",
    deployment: "",
    organization: "",
  });
  const [cloudflareData, setCloudflareData] = useState({ accountId: "" });
  const [shareLlmAccessToken, setShareLlmAccessToken] = useState("");
  const [clearDashboardToken, setClearDashboardToken] = useState(false);
  const [awsData, setAwsData] = useState({ profile: "", region: "", accessKeyId: "", sessionToken: "" });
  const [clearAwsSessionToken, setClearAwsSessionToken] = useState(false);
  const [region, setRegion] = useState("");
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState(null);
  const [validating, setValidating] = useState(false);
  const [validationResult, setValidationResult] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (connection) {
      setFormData({
        name: connection.name || "",
        priority: connection.priority || 1,
        apiKey: "",
      });
      // Load Azure-specific data if present
      if (connection.provider === "azure" && connection.providerSpecificData) {
        setAzureData({
          azureEndpoint: connection.providerSpecificData.azureEndpoint || "",
          apiVersion: connection.providerSpecificData.apiVersion || "2024-10-01-preview",
          deployment: connection.providerSpecificData.deployment || "",
          organization: connection.providerSpecificData.organization || "",
        });
      }
      if (connection.provider === "cloudflare-ai" && connection.providerSpecificData) {
        setCloudflareData({ accountId: connection.providerSpecificData.accountId || "" });
      }
      if (connection.provider === "sharellm") {
        setShareLlmAccessToken(connection.providerSpecificData?.accessToken || "");
      } else {
        setShareLlmAccessToken("");
      }
      setClearDashboardToken(false);
      if (AI_PROVIDERS?.[connection.provider]?.credentialForm === "aws") {
        const psd = connection.providerSpecificData || {};
        setAwsData({
          profile: psd.profile || "",
          region: psd.region || "",
          accessKeyId: psd.accessKeyId || "",
          sessionToken: "",
        });
        setClearAwsSessionToken(false);
      }
      // Load region for providers that support it (e.g. xiaomi-tokenplan)
      const providerCfg = AI_PROVIDERS?.[connection.provider];
      if (providerCfg?.regions) {
        const savedRegion = connection.providerSpecificData?.region || providerCfg.defaultRegion || providerCfg.regions[0]?.id || "";
        setRegion(savedRegion);
      }
      setTestResult(null);
      setValidationResult(null);
    }
  }, [connection, isOpen]);

  const isOAuth = connection?.authType === "oauth";
  const isAzure = connection?.provider === "azure";
  const isCloudflareAi = connection?.provider === "cloudflare-ai";
  const isShareLlm = connection?.provider === "sharellm";
  const isXingchiapi = connection?.provider === "xingchiapi";
  const isOpenMinds = connection?.provider === "openminds";
  const isSub2ApiSession = isXingchiapi || isOpenMinds;
  const isFuntokenApi = connection?.provider === "funtoken-api";
  const isU1s1 = connection?.provider === "u1s1" || connection?.provider === "u1s1-cn";
  const hasDashboardAccessToken = isShareLlm || isSub2ApiSession;
  const usesAwsCredentialForm = AI_PROVIDERS?.[connection?.provider]?.credentialForm === "aws";
  const isCompatible = connection
    ? (isOpenAICompatibleProvider(connection.provider) || isAnthropicCompatibleProvider(connection.provider))
    : false;
  const providerRegions = connection ? (AI_PROVIDERS?.[connection.provider]?.regions || null) : null;

  // Build providerSpecificData for region-aware providers
  const buildRegionSpecificData = () => {
    if (providerRegions && region) return { ...((connection?.providerSpecificData) || {}), region };
    return undefined;
  };

  // The server keeps a saved session token when this password field is blank. Other empty
  // fields still clear their saved values so a profile can be switched to static keys.
  const buildAwsSpecificData = () => ({
    profile: awsData.profile.trim(),
    region: awsData.region.trim(),
    accessKeyId: awsData.accessKeyId.trim(),
    sessionToken: clearAwsSessionToken ? null : awsData.sessionToken.trim(),
  });

  const handleTest = async () => {
    if (!connection?.provider) return;
    setTesting(true);
    setTestResult(null);
    try {
      const res = await fetch(`/api/providers/${connection.id}/test`, { method: "POST" });
      const data = await res.json();
      setTestResult(data.valid ? "success" : "failed");
    } catch {
      setTestResult("failed");
    } finally {
      setTesting(false);
    }
  };

  const handleValidate = async () => {
    if (!connection?.provider || !formData.apiKey) return;
    setValidating(true);
    setValidationResult(null);
    try {
      const res = await fetch("/api/providers/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider: connection.provider,
          apiKey: formData.apiKey,
          ...(isAzure ? { providerSpecificData: azureData } : {}),
          ...(isCloudflareAi ? { providerSpecificData: cloudflareData } : {}),
          ...(usesAwsCredentialForm ? { providerSpecificData: buildAwsSpecificData() } : {}),
          ...(providerRegions ? { providerSpecificData: buildRegionSpecificData() } : {}),
        }),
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
    if (!connection) return;
    setSaving(true);
    try {
      const updates = {
        name: formData.name,
        priority: formData.priority,
      };
      if (!isOAuth && formData.apiKey) {
        (updates as any).apiKey = formData.apiKey;
        let isValid = validationResult === "success";
        if (!isValid) {
          try {
            setValidating(true);
            setValidationResult(null);
            const res = await fetch("/api/providers/validate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                provider: connection.provider,
                apiKey: formData.apiKey,
                ...(isAzure ? { providerSpecificData: azureData } : {}),
                ...(isCloudflareAi ? { providerSpecificData: cloudflareData } : {}),
                ...(usesAwsCredentialForm ? { providerSpecificData: buildAwsSpecificData() } : {}),
                ...(providerRegions ? { providerSpecificData: buildRegionSpecificData() } : {}),
              }),
            });
            const data = await res.json();
            isValid = !!data.valid;
            setValidationResult(isValid ? "success" : "failed");
          } catch {
            setValidationResult("failed");
          } finally {
            setValidating(false);
          }
        }
        if (isValid) {
          (updates as any).testStatus = "active";
          (updates as any).lastError = null;
          (updates as any).lastErrorAt = null;
        }
      }
      
      // Add Azure-specific data if this is an Azure connection
      if (isAzure) {
        (updates as any).providerSpecificData = {
          azureEndpoint: azureData.azureEndpoint,
          apiVersion: azureData.apiVersion,
          deployment: azureData.deployment,
          organization: azureData.organization,
        };
      }
      if (isCloudflareAi) {
        (updates as any).providerSpecificData = { accountId: cloudflareData.accountId };
      }
      if (isShareLlm) {
        (updates as any).providerSpecificData = {
          ...(connection?.providerSpecificData || {}),
          accessToken: shareLlmAccessToken.trim() || null,
        };
      }
      if (isSub2ApiSession) {
        const trimmedToken = shareLlmAccessToken.trim();
        if (clearDashboardToken) {
          (updates as any).providerSpecificData = {
            ...(connection?.providerSpecificData || {}),
            accessToken: null,
            refreshToken: null,
          };
        } else if (trimmedToken) {
          (updates as any).providerSpecificData = {
            ...(connection?.providerSpecificData || {}),
            accessToken: trimmedToken,
            refreshToken: null,
          };
        }
      }
      if ((isFuntokenApi || isU1s1) && clearDashboardToken) {
        (updates as any).providerSpecificData = {
          ...(connection?.providerSpecificData || {}),
          accessToken: null,
          ...(isFuntokenApi ? { refreshToken: null } : {}),
        };
      }
      if (usesAwsCredentialForm) {
        (updates as any).providerSpecificData = buildAwsSpecificData();
      }
      // Persist updated region for region-aware providers
      if (providerRegions && region) {
        (updates as any).providerSpecificData = buildRegionSpecificData();
      }
      
      await onSave(updates);
    } finally {
      setSaving(false);
    }
  };

  if (!connection) return null;

  return (
    <Modal
      isOpen={isOpen}
      title="Edit Connection"
      subtitle={connection.name || undefined}
      icon="edit"
      className="pa-modal"
      onClose={onClose}
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">shield</span>
            {translate("Changes apply immediately to new requests")}
          </span>
          <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" onClick={handleSubmit} disabled={saving}>{saving ? "Saving..." : "Save Changes"}</Button>
        </>
      }
    >
      <div className="pa-form-grid">
        <div className="pa-half flex flex-col">
          <span className="pa-field-label">Name</span>
          <input
            type="text"
            value={formData.name}
            onChange={(e) => setFormData({ ...formData, name: e.target.value })}
            placeholder={isOAuth ? "Account name" : "Production Key"}
          />
        </div>
        {isOAuth && connection.email && (
          <div className="pa-half flex flex-col">
            <span className="pa-field-label">Email</span>
            <input type="text" value={connection.email} readOnly disabled />
          </div>
        )}
        <div className="pa-half flex flex-col">
          <span className="pa-field-label">Priority</span>
          <div className="pa-stepper">
            <button
              type="button"
              onClick={() => setFormData({ ...formData, priority: Math.max(1, formData.priority - 1) })}
              aria-label="Decrease priority"
            >
              <span className="material-symbols-outlined">remove</span>
            </button>
            <span>{formData.priority}</span>
            <button
              type="button"
              onClick={() => setFormData({ ...formData, priority: formData.priority + 1 })}
              aria-label="Increase priority"
            >
              <span className="material-symbols-outlined">add</span>
            </button>
          </div>
        </div>

        {!isOAuth && (
          <div className="pa-full flex flex-col">
            <span className="pa-field-label">API Key</span>
            <div className="pa-input-wrap">
              <input
                type="password"
                value={formData.apiKey}
                onChange={(e) => setFormData({ ...formData, apiKey: e.target.value })}
                placeholder="Enter a new API key"
              />
              <button
                type="button"
                className="pa-inside-btn"
                onClick={handleValidate}
                disabled={!formData.apiKey || validating || saving}
              >
                {validating ? "Checking..." : "Check"}
              </button>
            </div>
            <div className="pa-test-status">
              <span className="material-symbols-outlined">info</span>
              Leave blank to keep the current API key
            </div>
            {validationResult && (
              <div className={"pa-test-status " + (validationResult === "success" ? "is-ok" : "is-error")}>
                <span className="material-symbols-outlined">
                  {validationResult === "success" ? "check_circle" : "cancel"}
                </span>
                {validationResult === "success" ? "New key valid — replaces the saved key on save" : "Invalid"}
              </div>
            )}
          </div>
        )}

        {hasDashboardAccessToken && (
          <div className="pa-subpanel">
            <h3 className="pa-subpanel-title">
              <span className="material-symbols-outlined">account_balance_wallet</span>
              {translate("Wallet Balance (Optional)")}
            </h3>
            <div className="flex flex-col gap-2">
              <Input
                label={translate("Access Token")}
                type="password"
                value={shareLlmAccessToken}
                onChange={(e) => setShareLlmAccessToken(e.target.value)}
                placeholder={
                  isSub2ApiSession
                    ? translate("Leave blank to keep saved token; paste a new JWT to replace")
                    : translate("Optional: from Profile -> Security -> Access Token")
                }
                disabled={isSub2ApiSession && clearDashboardToken}
              />
              <span className="text-[11px] text-text-muted">
                {isOpenMinds
                  ? translate("Used to view quota and run daily check-in (can also be linked from the quota page)")
                  : isXingchiapi
                    ? translate("Used to view weekly quota and run daily check-in (can also be linked from the quota page)")
                    : translate("Only needed to view your ShareLLM wallet balance on the quota page")}
              </span>
              {isSub2ApiSession && (
                <label className="pa-check-row">
                  <input
                    type="checkbox"
                    checked={clearDashboardToken}
                    onChange={(e) => {
                      setClearDashboardToken(e.target.checked);
                      if (e.target.checked) setShareLlmAccessToken("");
                    }}
                  />
                  <span>{translate("Remove saved access token")}</span>
                </label>
              )}
            </div>
          </div>
        )}

        {(isFuntokenApi || isU1s1) && (() => {
          const psd = connection?.providerSpecificData || {};
          const rawName = isU1s1
            ? (typeof connection?.email === "string" && connection.email.trim()) || psd.u1s1Username
            : psd.funtokenUsername;
          const linkedName = typeof rawName === "string" ? rawName.trim() : "";
          const hasSession = isU1s1
            ? Boolean(linkedName || psd.u1s1UserId)
            : Boolean(linkedName || psd.funtokenUserId);
          return (
            <div className="pa-subpanel">
              <h3 className="pa-subpanel-title">
                <span className="material-symbols-outlined">account_balance_wallet</span>
                {translate("Browser authorization")}
              </h3>
              <div className="flex flex-col gap-2">
                <div className="text-xs text-text-main">
                  {hasSession
                    ? `${translate("Authorized via browser")}${linkedName ? `: ${linkedName}` : ""}`
                    : translate("Not authorized yet")}
                </div>
                <span className="text-[11px] text-text-muted">
                  {isU1s1
                    ? translate("Link your u1s1 session from the quota page")
                    : translate("Link your FunTokenAPI session from the quota page")}
                </span>
                {hasSession && (
                  <label className="pa-check-row">
                    <input
                      type="checkbox"
                      checked={clearDashboardToken}
                      onChange={(e) => setClearDashboardToken(e.target.checked)}
                    />
                    <span>{translate("Clear saved browser authorization")}</span>
                  </label>
                )}
              </div>
            </div>
          );
        })()}

        {isAzure && (
          <div className="pa-subpanel">
            <h3 className="pa-subpanel-title">
              <span className="material-symbols-outlined">cloud</span>
              Azure OpenAI configuration
            </h3>
            <div className="flex flex-col gap-3">
              <Input
                label="Azure Endpoint"
                value={azureData.azureEndpoint}
                onChange={(e) => setAzureData({ ...azureData, azureEndpoint: e.target.value })}
                placeholder="https://your-resource.openai.azure.com"
                hint="Your Azure OpenAI resource endpoint URL"
              />
              <Input
                label="Deployment Name"
                value={azureData.deployment}
                onChange={(e) => setAzureData({ ...azureData, deployment: e.target.value })}
                placeholder="gpt-4"
                hint="The deployment name in your Azure resource"
              />
              <Input
                label="API Version"
                value={azureData.apiVersion}
                onChange={(e) => setAzureData({ ...azureData, apiVersion: e.target.value })}
                placeholder="2024-10-01-preview"
                hint="Azure OpenAI API version to use"
              />
              <Input
                label="Organization"
                value={azureData.organization}
                onChange={(e) => setAzureData({ ...azureData, organization: e.target.value })}
                placeholder="Organization ID"
                hint="Required for billing"
              />
            </div>
          </div>
        )}

        {usesAwsCredentialForm && (
          <div className="pa-subpanel">
            <h3 className="pa-subpanel-title">
              <span className="material-symbols-outlined">cloud</span>
              AWS Bedrock credentials
            </h3>
            <div className="flex flex-col gap-3">
              <Input
                label="AWS Profile (SSO — recommended)"
                value={awsData.profile}
                onChange={(e) => setAwsData({ ...awsData, profile: e.target.value })}
                placeholder="my-sso-profile"
                hint="Clear this to use static keys instead; a profile takes precedence."
              />
              <Input
                label="Region"
                value={awsData.region}
                onChange={(e) => setAwsData({ ...awsData, region: e.target.value })}
                placeholder="us-east-1"
              />
              <Input
                label="Access Key ID (only for static keys)"
                value={awsData.accessKeyId}
                onChange={(e) => setAwsData({ ...awsData, accessKeyId: e.target.value })}
                placeholder="AKIA..."
              />
              <Input
                label="Session Token (only for temporary ASIA… keys)"
                type="password"
                value={awsData.sessionToken}
                onChange={(e) => setAwsData({ ...awsData, sessionToken: e.target.value })}
                placeholder="FwoGZXIvYXdz..."
                hint="Leave blank to keep the saved token. Enter a new token to replace it."
                disabled={clearAwsSessionToken}
              />
              <label className="pa-check-row">
                <input
                  type="checkbox"
                  checked={clearAwsSessionToken}
                  onChange={(e) => {
                    setClearAwsSessionToken(e.target.checked);
                    if (e.target.checked) setAwsData({ ...awsData, sessionToken: "" });
                  }}
                />
                <span>Remove saved session token</span>
              </label>
            </div>
          </div>
        )}

        {providerRegions && (
          <Select
            label="Region"
            value={region}
            onChange={(e) => setRegion(e.target.value)}
            options={providerRegions.map((r) => ({ value: r.id, label: r.label }))}
          />
        )}

        {!isCompatible && !isAzure && !isCloudflareAi && (
          <div className="pa-modal-test">
            <button
              type="button"
              className="pa-btn"
              onClick={handleTest}
              disabled={testing}
            >
              <span className="material-symbols-outlined">bolt</span>
              {testing ? "Testing..." : "Test connection"}
            </button>
            {testResult && (
              <div className={"pa-test-status " + (testResult === "success" ? "is-ok" : "is-error")}>
                <span className="material-symbols-outlined">
                  {testResult === "success" ? "check_circle" : "cancel"}
                </span>
                {testResult === "success" ? "Valid" : "Failed"}
              </div>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

EditConnectionModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  connection: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    email: PropTypes.string,
    priority: PropTypes.number,
    authType: PropTypes.string,
    provider: PropTypes.string,
    providerSpecificData: PropTypes.object,
  }),
  proxyPools: PropTypes.arrayOf(PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
  })),
  onSave: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
