import { useState, useEffect } from "react";
import PropTypes from "prop-types";
import { Modal, Button, Input } from "@/shared/components";

/**
 * Kiro Auth Method Selection Modal
 * Auto-detects token from AWS SSO cache or allows manual import
 */
export default function KiroAuthModal({ isOpen, onMethodSelect, onClose }: any) {
  const [selectedMethod, setSelectedMethod] = useState(null);
  const [idcStartUrl, setIdcStartUrl] = useState("");
  const [idcRegion, setIdcRegion] = useState("us-east-1");
  const [refreshToken, setRefreshToken] = useState("");
  const [cliProxyJson, setCliProxyJson] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [apiKeyRegion, setApiKeyRegion] = useState("us-east-1");
  const [error, setError] = useState(null);
  const [importing, setImporting] = useState(false);
  const [autoDetecting, setAutoDetecting] = useState(false);
  const [autoDetected, setAutoDetected] = useState(false);
  const [idcCredentials, setIdcCredentials] = useState(null);

  // Auto-detect token when import method is selected
  useEffect(() => {
    if (selectedMethod !== "import" || !isOpen) return;

    const autoDetect = async () => {
      setAutoDetecting(true);
      setError(null);
      setAutoDetected(false);
      setIdcCredentials(null);

      try {
        const res = await fetch("/api/oauth/kiro/auto-import");
        const data = await res.json();

        if (data.found) {
          setRefreshToken(data.refreshToken);
          setAutoDetected(true);
          // Store IDC/organization credentials if present
          if (data.clientId && data.clientSecret) {
            setIdcCredentials({
              clientId: data.clientId,
              clientSecret: data.clientSecret,
              region: data.region,
              authMethod: data.authMethod,
              profileArn: data.profileArn,
            });
          }
        } else {
          setError(data.error || "Could not auto-detect token");
        }
      } catch (err) {
        setError("Failed to auto-detect token");
      } finally {
        setAutoDetecting(false);
      }
    };

    autoDetect();
  }, [selectedMethod, isOpen]);

  const handleMethodSelect = (method) => {
    setSelectedMethod(method);
    setError(null);
  };

  const handleBack = () => {
    setSelectedMethod(null);
    setError(null);
  };

  const handleImportToken = async () => {
    if (!refreshToken.trim()) {
      setError("Please enter a refresh token");
      return;
    }

    setImporting(true);
    setError(null);

    try {
      const res = await fetch("/api/oauth/kiro/import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          refreshToken: refreshToken.trim(),
          ...(idcCredentials || {}),
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Import failed");
      }

      // Success - notify parent to refresh connections
      onMethodSelect("import");
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
    }
  };

  const handleImportCliProxyJson = async () => {
    if (!cliProxyJson.trim()) {
      setError("Please paste CLIProxyAPI auth JSON");
      return;
    }

    setImporting(true);
    setError(null);

    try {
      const res = await fetch("/api/oauth/kiro/import-cli-proxy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ json: cliProxyJson.trim() }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "CLIProxyAPI import failed");
      }

      onMethodSelect("import-cli-proxy");
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
    }
  };

  const handleIdcContinue = () => {
    if (!idcStartUrl.trim()) {
      setError("Please enter your IDC start URL");
      return;
    }
    onMethodSelect("idc", { startUrl: idcStartUrl.trim(), region: idcRegion });
  };

  const handleApiKeyImport = async () => {
    if (!apiKey.trim()) {
      setError("Please enter an API key");
      return;
    }

    setImporting(true);
    setError(null);

    try {
      const res = await fetch("/api/oauth/kiro/api-key", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          apiKey: apiKey.trim(),
          region: apiKeyRegion.trim() || "us-east-1",
        }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Import failed");
      }

      // Success - notify parent to refresh connections
      onMethodSelect("api-key");
    } catch (err) {
      setError(err.message);
    } finally {
      setImporting(false);
    }
  };

  const handleSocialLogin = (provider) => {
    onMethodSelect("social", { provider });
  };

  const methodCards = [
    { id: "builder-id", icon: "shield", title: "AWS Builder ID", desc: "Recommended for most users. Requires a free AWS account.", onClick: () => onMethodSelect("builder-id") },
    { id: "idc", icon: "business", title: "AWS IAM Identity Center", desc: "For enterprises with a custom AWS Identity Center.", onClick: () => handleMethodSelect("idc") },
    { id: "api-key", icon: "key", title: "API Key", desc: "Long-lived Kiro / CodeWhisperer key for headless auth.", onClick: () => handleMethodSelect("api-key") },
    { id: "import", icon: "file_upload", title: "Import Token", desc: "Paste a refresh token from the Kiro IDE.", onClick: () => handleMethodSelect("import") },
    { id: "import-cli-proxy", icon: "data_object", title: "Import CLIProxyAPI JSON", desc: "Paste the external_idp auth JSON from CLIProxyAPI.", onClick: () => handleMethodSelect("import-cli-proxy") },
  ];

  const renderFooter = () => {
    if (!selectedMethod) {
      return <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>;
    }
    const back = (
      <Button variant="ghost" size="sm" onClick={handleBack} disabled={importing}>
        Back
      </Button>
    );
    if (selectedMethod === "idc") {
      return (
        <>
          {back}
          <Button size="sm" onClick={handleIdcContinue} disabled={!idcStartUrl.trim()}>Continue</Button>
        </>
      );
    }
    if (selectedMethod === "api-key") {
      return (
        <>
          {back}
          <Button size="sm" onClick={handleApiKeyImport} disabled={importing || !apiKey.trim()}>
            {importing ? "Validating..." : "Add API key"}
          </Button>
        </>
      );
    }
    if (selectedMethod === "import") {
      return (
        <>
          {back}
          <Button size="sm" onClick={handleImportToken} disabled={importing || !refreshToken.trim()}>
            {importing ? "Importing..." : "Import token"}
          </Button>
        </>
      );
    }
    if (selectedMethod === "import-cli-proxy") {
      return (
        <>
          {back}
          <Button size="sm" onClick={handleImportCliProxyJson} disabled={importing || !cliProxyJson.trim()}>
            {importing ? "Importing..." : "Import JSON"}
          </Button>
        </>
      );
    }
    if (selectedMethod === "social-google" || selectedMethod === "social-github") {
      const which = selectedMethod === "social-google" ? "google" : "github";
      return (
        <>
          {back}
          <Button size="sm" onClick={() => handleSocialLogin(which)}>Continue with {which === "google" ? "Google" : "GitHub"}</Button>
        </>
      );
    }
    return <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>;
  };

  return (
    <Modal
      isOpen={isOpen}
      title="Connect Kiro"
      subtitle="Choose how Orlaya authenticates with your Kiro account"
      icon="cloud"
      onClose={onClose}
      size="lg"
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            Tokens are stored in the local database
          </span>
          {renderFooter()}
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        {!selectedMethod && (
          <div className="pa-choice-list">
            {methodCards.map((m) => (
              <button key={m.id} type="button" className="pa-choice-row" onClick={m.onClick}>
                <span className="material-symbols-outlined">{m.icon}</span>
                <span className="pa-choice-body">
                  <span className="pa-choice-title">{m.title}</span>
                  <span className="pa-choice-desc">{m.desc}</span>
                </span>
                <span className="material-symbols-outlined pa-choice-arrow">chevron_right</span>
              </button>
            ))}
          </div>
        )}

        {selectedMethod === "idc" && (
          <>
            <Input
              label="IDC Start URL"
              value={idcStartUrl}
              onChange={(e) => setIdcStartUrl(e.target.value)}
              placeholder="https://your-org.awsapps.com/start"
              hint="Your organization's AWS IAM Identity Center URL"
            />
            <Input
              label="AWS Region"
              value={idcRegion}
              onChange={(e) => setIdcRegion(e.target.value)}
              placeholder="us-east-1"
              hint="AWS region for your Identity Center, defaults to us-east-1"
            />
            {error && (
              <p className="pa-test-status is-error">
                <span className="material-symbols-outlined">error</span>
                <span className="break-words">{error}</span>
              </p>
            )}
          </>
        )}

        {selectedMethod === "api-key" && (
          <>
            <div className="pa-callout">
              <span className="material-symbols-outlined">info</span>
              <div>
                <div className="pa-callout-desc">
                  Paste a long-lived Kiro / CodeWhisperer API key. It is validated against AWS and stored as a bearer credential, with no refresh.
                </div>
              </div>
            </div>
            <Input
              label="API Key"
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder="Paste your Kiro API key..."
            />
            <Input
              label="AWS Region"
              value={apiKeyRegion}
              onChange={(e) => setApiKeyRegion(e.target.value)}
              placeholder="us-east-1"
              hint="AWS region for the key, defaults to us-east-1"
            />
            {error && (
              <p className="pa-test-status is-error">
                <span className="material-symbols-outlined">error</span>
                <span className="break-words">{error}</span>
              </p>
            )}
          </>
        )}

        {(selectedMethod === "social-google" || selectedMethod === "social-github") && (
          <div className="pa-callout is-warning">
            <span className="material-symbols-outlined">info</span>
            <div>
              <div className="pa-callout-title">Manual callback required</div>
              <div className="pa-callout-desc">
                After signing in, copy the callback URL from your browser and paste it back here.
              </div>
            </div>
          </div>
        )}

        {selectedMethod === "import" && (
          <>
            {autoDetecting && (
              <div className="pa-oauth-wait" style={{ marginTop: 0 }}>
                <span className="material-symbols-outlined animate-spin">progress_activity</span>
                <span>Auto-detecting the token from the AWS SSO cache...</span>
              </div>
            )}

            {!autoDetecting && (
              <>
                {autoDetected ? (
                  <p className="pa-test-status is-ok">
                    <span className="material-symbols-outlined">check_circle</span>
                    <span>Token auto-detected from Kiro IDE successfully</span>
                  </p>
                ) : (
                  !error && (
                    <div className="pa-callout">
                      <span className="material-symbols-outlined">info</span>
                      <div>
                        <div className="pa-callout-desc">Kiro IDE not detected. Paste the refresh token manually below.</div>
                      </div>
                    </div>
                  )
                )}

                <Input
                  label="Refresh Token"
                  value={refreshToken}
                  onChange={(e) => setRefreshToken(e.target.value)}
                  placeholder="Token will be auto-filled..."
                />

                {error && (
                  <p className="pa-test-status is-error">
                    <span className="material-symbols-outlined">error</span>
                    <span className="break-words">{error}</span>
                  </p>
                )}
              </>
            )}
          </>
        )}

        {selectedMethod === "import-cli-proxy" && (
          <>
            <div className="pa-callout">
              <span className="material-symbols-outlined">info</span>
              <div>
                <div className="pa-callout-desc">
                  Paste the Kiro CLIProxyAPI auth JSON with auth_method=external_idp. Only Microsoft login token endpoints are accepted.
                </div>
              </div>
            </div>
            <div>
              <span className="pa-field-label">CLIProxyAPI auth JSON</span>
              <div className="pa-input-wrap">
                <textarea
                  value={cliProxyJson}
                  onChange={(e) => setCliProxyJson(e.target.value)}
                  placeholder={'{"auth_method":"external_idp","access_token":"...","refresh_token":"...","client_id":"...","token_endpoint":"https://login.microsoftonline.com/.../oauth2/v2.0/token","profile_arn":"...","scopes":"..."}'}
                  rows={7}
                />
              </div>
            </div>
            {error && (
              <p className="pa-test-status is-error">
                <span className="material-symbols-outlined">error</span>
                <span className="break-words">{error}</span>
              </p>
            )}
          </>
        )}
      </div>
    </Modal>
  );
}

KiroAuthModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onMethodSelect: PropTypes.func.isRequired,
  onClose: PropTypes.func.isRequired,
};
