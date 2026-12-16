import { useState } from "react";
import PropTypes from "prop-types";
import { Button, Modal } from "@/shared/components";
import { translate } from "@/i18n/runtime";

const PLACEHOLDER = `[
  {
    "accessToken": "<access-token>",
    "refreshToken": "<refresh-token>",
    "idToken": "<id-token>",
    "email": "user@example.com"
  }
]`;

function normalizeToArray(parsed) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === "object") {
    if (Array.isArray(parsed.accounts)) return parsed.accounts;
    return [parsed];
  }
  return null;
}

export default function BulkImportCodexModal({ isOpen, onClose, onSuccess }: any) {
  const [jsonText, setJsonText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [parseError, setParseError] = useState("");
  const [result, setResult] = useState(null);

  const handleClose = () => {
    if (submitting) return;
    setJsonText("");
    setParseError("");
    setResult(null);
    onClose();
  };

  const handleSubmit = async () => {
    setParseError("");
    setResult(null);

    const trimmed = jsonText.trim();
    if (!trimmed) return;

    let parsed;
    try {
      parsed = JSON.parse(trimmed);
    } catch (err) {
      setParseError(`${translate("Invalid JSON")}: ${err.message}`);
      return;
    }

    const accounts = normalizeToArray(parsed);
    if (!accounts || accounts.length === 0) {
      setParseError(translate("No accounts found in input"));
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch("/api/oauth/codex/bulk-import", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ accounts }),
      });
      const data = await res.json();
      if (!res.ok) {
        setParseError(translate(data?.error || `Request failed: ${res.status}`));
        return;
      }
      setResult(data);
      if (data.success > 0 && typeof onSuccess === "function") {
        onSuccess();
      }
    } catch (err) {
      setParseError(translate(err.message || "Request failed"));
    } finally {
      setSubmitting(false);
    }
  };

  const failedItems = result?.results?.filter((r) => !r.ok) || [];

  return (
    <Modal
      isOpen={isOpen}
      title={translate("Bulk Add Codex Accounts")}
      subtitle={translate("Paste account JSON to import in one pass")}
      icon="upload_file"
      className="pa-modal"
      onClose={handleClose}
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">lock</span>
            {translate("Tokens are stored in the local database")}
          </span>
          <Button variant="ghost" size="sm" onClick={handleClose} disabled={submitting}>
            {translate("Close")}
          </Button>
          <Button size="sm" onClick={handleSubmit} disabled={submitting || !jsonText.trim()}>
            {submitting ? translate("Importing...") : translate("Import All")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3.5">
        <div className="pa-callout">
          <span className="material-symbols-outlined">data_object</span>
          <span>
            <span className="pa-callout-title">{translate("JSON array of account objects")}</span>
            <span className="pa-callout-desc">
              {translate(
                "Each entry must include accessToken, and ideally refreshToken and idToken."
              )}
            </span>
          </span>
        </div>

        <textarea
          className="w-full font-mono"
          placeholder={PLACEHOLDER}
          value={jsonText}
          onChange={(e) => setJsonText(e.target.value)}
          disabled={submitting}
        />

        {parseError && (
          <p className="pa-test-status is-error">
            <span className="material-symbols-outlined">error</span>
            <span className="break-words">{parseError}</span>
          </p>
        )}

        {result && (
          <div className="flex flex-col gap-2">
            <p className={result.failed > 0 ? "pa-test-status is-warn" : "pa-test-status is-ok"}>
              <span className="material-symbols-outlined">
                {result.failed > 0 ? "warning" : "check_circle"}
              </span>
              <span>
                {result.success} {translate("added")}
                {result.failed > 0 ? `, ${result.failed} ${translate("failed")}` : ""}
              </span>
            </p>
            {failedItems.length > 0 && (
              <ul className="pa-import-errors">
                {failedItems.map((item) => (
                  <li key={item.index}>
                    [{item.index}] {item.error}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}

BulkImportCodexModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  onClose: PropTypes.func.isRequired,
  onSuccess: PropTypes.func,
};
