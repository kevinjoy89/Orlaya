import { useState } from "react";
import PropTypes from "prop-types";
import { Modal, Button, Input, OAuthModal } from "@/shared/components";

const GITLAB_COM = "https://gitlab.com";

function getRedirectUri() {
  if (typeof window === "undefined") return "http://localhost/callback";
  const port = window.location.port || (window.location.protocol === "https:" ? "443" : "80");
  return `http://localhost:${port}/callback`;
}

/**
 * GitLab Duo Authentication Modal
 * Supports two modes:
 * - OAuth (PKCE): requires OAuth App Client ID (and optional Client Secret)
 * - PAT: requires Personal Access Token
 */
export default function GitLabAuthModal({ isOpen, providerInfo, onSuccess, onClose }: any) {
  const [mode, setMode] = useState(null); // null | "oauth" | "pat"
  const [baseUrl, setBaseUrl] = useState(GITLAB_COM);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [pat, setPat] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [showOAuth, setShowOAuth] = useState(false);
  const [oauthMeta, setOauthMeta] = useState(null);

  const reset = () => {
    setMode(null);
    setBaseUrl(GITLAB_COM);
    setClientId("");
    setClientSecret("");
    setPat("");
    setError(null);
    setLoading(false);
    setShowOAuth(false);
    setOauthMeta(null);
  };

  const handleClose = () => {
    reset();
    onClose();
  };

  const handleOAuthStart = () => {
    if (!clientId.trim()) {
      setError("Client ID is required");
      return;
    }
    setError(null);
    setOauthMeta({ baseUrl: baseUrl.trim() || GITLAB_COM, clientId: clientId.trim(), clientSecret: clientSecret.trim() });
    setShowOAuth(true);
  };

  const handlePATSubmit = async () => {
    if (!pat.trim()) {
      setError("Personal Access Token is required");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/oauth/gitlab/pat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: pat.trim(), baseUrl: baseUrl.trim() || GITLAB_COM }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || "Authentication failed");
      onSuccess?.();
      handleClose();
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  if (!isOpen) return null;

  // Sub-modal for OAuth PKCE flow
  if (showOAuth && oauthMeta) {
    return (
      <OAuthModal
        isOpen
        provider="gitlab"
        providerInfo={providerInfo}
        oauthMeta={oauthMeta}
        onSuccess={() => { onSuccess?.(); handleClose(); }}
        onClose={() => { setShowOAuth(false); setOauthMeta(null); }}
      />
    );
  }

  const note = (
    <span className="pa-modal-note mr-auto">
      <span className="material-symbols-outlined">lock</span>
      Stored in the local database
    </span>
  );

  return (
    <Modal
      isOpen={isOpen}
      title="Connect GitLab Duo"
      subtitle="Choose how Orlaya authenticates with your GitLab instance"
      icon="hub"
      onClose={handleClose}
      size="lg"
      footer={
        <>
          {note}
          {mode ? (
            <>
              <Button variant="ghost" size="sm" onClick={() => { setMode(null); setError(null); }}>
                Back
              </Button>
              {mode === "oauth" ? (
                <Button size="sm" onClick={handleOAuthStart} disabled={!clientId.trim()}>
                  Authorize
                </Button>
              ) : (
                <Button size="sm" onClick={handlePATSubmit} disabled={!pat.trim() || loading}>
                  {loading ? "Connecting..." : "Connect"}
                </Button>
              )}
            </>
          ) : (
            <Button variant="ghost" size="sm" onClick={handleClose}>Cancel</Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        {!mode && (
          <>
            <p className="pa-callout-desc" style={{ margin: 0 }}>
              GitLab Duo accepts either an OAuth application or a personal access token.
            </p>
            <div className="pa-choice-grid">
              <button type="button" className="pa-choice" onClick={() => setMode("oauth")}>
                <span className="material-symbols-outlined">lock_open</span>
                <div>
                  <div className="pa-choice-title">OAuth App</div>
                  <div className="pa-choice-desc">Authorize through a GitLab OAuth application with PKCE</div>
                </div>
              </button>
              <button type="button" className="pa-choice" onClick={() => setMode("pat")}>
                <span className="material-symbols-outlined">key</span>
                <div>
                  <div className="pa-choice-title">Personal Access Token</div>
                  <div className="pa-choice-desc">Paste a PAT with the api and ai_features scopes</div>
                </div>
              </button>
            </div>
          </>
        )}

        {mode === "oauth" && (
          <>
            <p className="pa-callout-desc" style={{ margin: 0 }}>
              Create an OAuth app at{" "}
              <a href={`${baseUrl.trim() || GITLAB_COM}/-/profile/applications`} target="_blank" rel="noreferrer">
                GitLab Applications
              </a>{" "}
              with the redirect URI <code>{getRedirectUri()}</code>.
            </p>
            <Input label="GitLab Base URL" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={GITLAB_COM} />
            <Input label="Client ID" value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Your OAuth application client ID" />
            <Input label="Client Secret (optional for PKCE)" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} placeholder="Leave empty for a public PKCE app" />
            {error && (
              <p className="pa-test-status is-error">
                <span className="material-symbols-outlined">error</span>
                <span className="break-words">{error}</span>
              </p>
            )}
          </>
        )}

        {mode === "pat" && (
          <>
            <p className="pa-callout-desc" style={{ margin: 0 }}>
              Create a token at{" "}
              <a href={`${baseUrl.trim() || GITLAB_COM}/-/user_settings/personal_access_tokens`} target="_blank" rel="noreferrer">
                GitLab Access Tokens
              </a>{" "}
              with the <code>api</code>, <code>read_user</code> and <code>ai_features</code> scopes.
            </p>
            <Input label="GitLab Base URL" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder={GITLAB_COM} />
            <Input label="Personal Access Token" value={pat} onChange={(e) => setPat(e.target.value)} placeholder="glpat-xxxxxxxxxxxxxxxxxxxx" type="password" />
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

GitLabAuthModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  providerInfo: PropTypes.shape({ name: PropTypes.string }),
  onSuccess: PropTypes.func,
  onClose: PropTypes.func.isRequired,
};
