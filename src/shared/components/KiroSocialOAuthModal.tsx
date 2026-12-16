import { useState, useEffect, useRef } from "react";
import PropTypes from "prop-types";
import { translate } from "@/i18n/runtime";
import { Modal, Button, Input } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";

/**
 * Kiro Social OAuth Modal (Google/GitHub)
 * Handles manual callback URL flow for social login
 */
export default function KiroSocialOAuthModal({ isOpen, provider, onSuccess, onClose }: any) {
  const [step, setStep] = useState("loading"); // loading | input | success | error
  const [authUrl, setAuthUrl] = useState("");
  const [authData, setAuthData] = useState(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [error, setError] = useState(null);
  const { copied, copy } = useCopyToClipboard();
  const openedRef = useRef(false);

  // Reset auto-open guard when modal closes so it can re-open next session.
  useEffect(() => {
    if (!isOpen) openedRef.current = false;
  }, [isOpen]);

  // Initialize auth flow
  useEffect(() => {
    if (!isOpen || !provider) return;

    const initAuth = async () => {
      try {
        setError(null);
        setStep("loading");

        const res = await fetch(`/api/oauth/kiro/social-authorize?provider=${provider}`);
        const data = await res.json();

        if (!res.ok) {
          throw new Error(data.error);
        }

        setAuthData(data);
        setAuthUrl(data.authUrl);
        setStep("input");

        // Auto-open browser once per modal session.
        if (!openedRef.current) {
          openedRef.current = true;
          window.open(data.authUrl, "_blank");
        }
      } catch (err) {
        setError(err.message);
        setStep("error");
      }
    };

    initAuth();
  }, [isOpen, provider]);

  const handleManualSubmit = async () => {
    try {
      setError(null);
      
      // Parse callback URL - can be either kiro:// or http://localhost format
      let url;
      try {
        url = new URL(callbackUrl);
      } catch (e) {
        // If URL parsing fails, might be malformed
        throw new Error("Invalid callback URL format");
      }

      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      const errorParam = url.searchParams.get("error");

      if (errorParam) {
        throw new Error(url.searchParams.get("error_description") || errorParam);
      }

      if (!code) {
        throw new Error("No authorization code found in URL");
      }

      // Exchange code for tokens
      const res = await fetch("/api/oauth/kiro/social-exchange", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          codeVerifier: authData.codeVerifier,
          provider,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setStep("success");
      onSuccess?.();
    } catch (err) {
      setError(err.message);
      setStep("error");
    }
  };

  const providerName = provider === "google" ? "Google" : "GitHub";

  return (
    <Modal
      isOpen={isOpen}
      title={`Connect Kiro via ${providerName}`}
      subtitle="Browser authorization flow with a manual callback"
      icon="cloud"
      onClose={onClose}
      size="lg"
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            Your password is never stored
          </span>
          {step === "input" && (
            <>
              <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
              <Button size="sm" onClick={handleManualSubmit} disabled={!callbackUrl}>
                Connect
              </Button>
            </>
          )}
          {step === "success" && (
            <Button size="sm" onClick={onClose}>Done</Button>
          )}
          {step === "error" && (
            <>
              <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
              <Button size="sm" onClick={() => setStep("input")}>Try again</Button>
            </>
          )}
          {step === "loading" && (
            <Button variant="ghost" size="sm" onClick={onClose}>Cancel</Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        {step === "loading" && (
          <div className="pa-oauth-wait" style={{ marginTop: 0 }}>
            <span className="material-symbols-outlined animate-spin">progress_activity</span>
            <span>Setting up {providerName} authentication...</span>
          </div>
        )}

        {step === "input" && (
          <>
            <div className="pa-oauth-steps">
              <div className="pa-oauth-step">
                <span className="pa-step-num">1</span>
                <div>
                  <div className="pa-step-title">Sign in with {providerName}</div>
                  <div className="pa-step-desc">
                    The authorization page opens in your default browser and returns here when you are done.
                  </div>
                </div>
              </div>
              <div className="pa-oauth-step">
                <span className="pa-step-num">2</span>
                <div>
                  <div className="pa-step-title">Copy the callback URL</div>
                  <div className="pa-step-desc">
                    After approving, copy the full URL from your browser address bar.
                  </div>
                </div>
              </div>
              <div className="pa-oauth-step">
                <span className="pa-step-num">3</span>
                <div>
                  <div className="pa-step-title">The connection is created automatically</div>
                  <div className="pa-step-desc">
                    Paste the URL below and Orlaya exchanges the code for tokens.
                  </div>
                </div>
              </div>
            </div>

            <div className="pa-oauth-box">
              <span className="material-symbols-outlined">link</span>
              <span>{authUrl || "Waiting for the authorization URL..."}</span>
              <button
                type="button"
                className="pa-oauth-copy"
                onClick={() => copy(authUrl, "auth_url")}
                disabled={!authUrl}
                aria-label="Copy authorization URL"
              >
                <span className="material-symbols-outlined">
                  {copied === "auth_url" ? "check" : "content_copy"}
                </span>
              </button>
            </div>

            <div className="pa-divider" />

            <div>
              <span className="pa-field-label">Or paste the callback URL</span>
              <div className="pa-input-wrap">
                <input
                  value={callbackUrl}
                  onChange={(e) => setCallbackUrl(e.target.value)}
                  placeholder="kiro://kiro.kiroAgent/authenticate-success?code=..."
                />
              </div>
              <p className="pa-test-status">
                <span className="material-symbols-outlined">info</span>
                <span>After approving, copy the full URL from your browser address bar</span>
              </p>
            </div>
          </>
        )}

        {step === "success" && (
          <p className="pa-test-status is-ok">
            <span className="material-symbols-outlined">check_circle</span>
            <span>Your Kiro account via {providerName} has been connected</span>
          </p>
        )}

        {step === "error" && (
          <div className="pa-callout is-danger">
            <span className="material-symbols-outlined">error</span>
            <div>
              <div className="pa-callout-title">Connection failed</div>
              <div className="pa-callout-desc">{error}</div>
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}

KiroSocialOAuthModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  provider: PropTypes.oneOf(["google", "github"]).isRequired,
  onSuccess: PropTypes.func,
  onClose: PropTypes.func.isRequired,
};
