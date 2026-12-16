import { useState } from "react";
import PropTypes from "prop-types";
import { Modal, Button, Input } from "@/shared/components";

/**
 * iFlow Cookie Authentication Modal
 * User pastes browser cookie to get fresh API key
 */
export default function IFlowCookieModal({ isOpen, onSuccess, onClose }: any) {
  const [cookie, setCookie] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [success, setSuccess] = useState(false);

  const handleSubmit = async () => {
    if (!cookie.trim()) {
      setError("Please paste your cookie");
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const res = await fetch("/api/oauth/iflow/cookie", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cookie: cookie.trim() }),
      });

      const data = await res.json();

      if (!res.ok) {
        throw new Error(data.error || "Authentication failed");
      }

      setSuccess(true);
      setTimeout(() => {
        onSuccess?.();
        handleClose();
      }, 1500);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleClose = () => {
    setCookie("");
    setError(null);
    setSuccess(false);
    onClose?.();
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="iFlow Cookie Authentication"
      subtitle="Exchange a browser cookie for a fresh iFlow API key"
      icon="cookie"
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            The cookie is only used once, locally
          </span>
          <Button variant="ghost" size="sm" onClick={handleClose} disabled={loading}>
            Cancel
          </Button>
          <Button size="sm" onClick={handleSubmit} disabled={loading || !cookie.trim()}>
            {loading ? "Authenticating..." : "Authenticate"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        {success ? (
          <div className="pa-oauth-wait" style={{ marginTop: 0 }}>
            <span className="material-symbols-outlined">check_circle</span>
            <span>Authentication successful, a fresh API key was obtained</span>
          </div>
        ) : (
          <>
            <p className="pa-callout-desc" style={{ margin: 0 }}>
              Paste the cookie your browser holds for{" "}
              <a href="https://platform.iflow.cn" target="_blank" rel="noopener noreferrer">
                platform.iflow.cn
              </a>{" "}
              to mint a new API key.
            </p>

            <div className="pa-callout">
              <span className="material-symbols-outlined">info</span>
              <div>
                <div className="pa-callout-title">How to get the cookie</div>
                <ol className="pa-callout-list">
                  <li>Open platform.iflow.cn and sign in</li>
                  <li>Open DevTools (F12), then Application, then Cookies</li>
                  <li>Copy the whole cookie string, it must include BXAuth</li>
                </ol>
              </div>
            </div>

            <div>
              <span className="pa-field-label">Cookie string</span>
              <div className="pa-input-wrap">
                <textarea
                  value={cookie}
                  onChange={(e) => setCookie(e.target.value)}
                  placeholder="BXAuth=xxx; ..."
                  rows={4}
                  disabled={loading}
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

IFlowCookieModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onSuccess: PropTypes.func,
  onClose: PropTypes.func,
};
