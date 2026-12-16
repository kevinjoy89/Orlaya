import { useCallback, useEffect, useState } from "react";
import PropTypes from "prop-types";
import { Badge } from "@/shared/components";
import { useNotificationStore } from "@/store/notificationStore";
import { translate } from '@/i18n/runtime';


// Mirrors the server-side gate in /api/providers/[id]/overrides — client check is UX only
const BLOCKED_HEADERS = ["host", "content-length", "content-type", "connection", "transfer-encoding", "authorization", "cookie"];
const HEADER_NAME_RE = /^[A-Za-z0-9-]+$/;

export default function CustomConfigCard({ providerId }: any) {
  const notify = useNotificationStore();
  const [rows, setRows] = useState([{ name: "", value: "" }]);
  const [builtin, setBuiltin] = useState({});
  const [hasOverride, setHasOverride] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/providers/${providerId}/overrides`, { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        // Effective set = registry built-ins with user overrides layered on top
        const builtinHeaders = data.builtinHeaders || {};
        const effective = { ...builtinHeaders, ...(data.headers || {}) };
        const headerRows = Object.entries(effective).map(([name, value]) => ({ name, value: String(value) }));
        setBuiltin(builtinHeaders);
        setRows(headerRows.length ? headerRows : [{ name: "", value: "" }]);
        setHasOverride(Object.keys(data.headers || {}).length > 0);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [providerId]);

  const setRow = (i, field, value) => {
    setRows((prev) => prev.map((r, idx) => (idx === i ? { ...r, [field]: value } : r)));
  };

  const save = useCallback(async () => {
    // Diff-on-save: only rows differing from the registry default become overrides,
    // so a code-side registry bump still wins for everything the user left alone.
    const headers = {};
    for (const r of rows.filter((r) => r.name.trim())) {
      const name = r.name.trim();
      if (!HEADER_NAME_RE.test(name)) {
        (notify as any).error(translate(`Invalid header name: ${name}`));
        return;
      }
      if (BLOCKED_HEADERS.includes(name.toLowerCase())) {
        (notify as any).error(translate(`Header ${name} cannot be overridden`));
        return;
      }
      if (name in headers) {
        (notify as any).error(translate(`Duplicate header name: ${name}`));
        return;
      }
      if (r.value !== builtin[name]) headers[name] = r.value;
    }

    setSaving(true);
    try {
      const res = await fetch(`/api/providers/${providerId}/overrides`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ headers }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        (notify as any).error(translate(err.error || "Failed to save"));
        return;
      }
      setHasOverride(Object.keys(headers).length > 0);
      (notify as any).success(translate("Custom headers saved"));
    } finally {
      setSaving(false);
    }
  }, [rows, builtin, providerId, notify]);

  const resetToBuiltin = () => {
    setRows(Object.entries(builtin).map(([name, value]) => ({ name, value: String(value) })));
  };

  // Only render when there is something to customize: registry headers or existing overrides
  if (Object.keys(builtin).length === 0 && !hasOverride) return null;

  return (
    <section className="pa-card">
      <div className="pa-card-head">
        <div className="pa-card-heading">
          <h2 className="pa-card-title">{translate("Custom Headers")}</h2>
          <p className="pa-card-sub">{translate("Extra headers appended to every upstream request")}</p>
        </div>
        <div className="pa-card-head-right">
          {hasOverride && <Badge variant="success" size="sm">{translate("Active")}</Badge>}
          <button
            type="button"
            onClick={() => setRows((prev) => [...prev, { name: "", value: "" }])}
            className="pa-btn pa-btn-ghost"
          >
            <span className="material-symbols-outlined">add</span>
            {translate("Add header")}
          </button>
        </div>
      </div>

      <div className="pa-header-table">
        <div className="pa-header-th">
          <span>{translate("Header")}</span>
          <span>{translate("Value")}</span>
          <span />
        </div>
        {rows.map((row, i) => {
          const overridden = row.name.trim() in builtin && row.value !== builtin[row.name.trim()];
          return (
            <div key={i} className="pa-header-tr">
              <input
                value={row.name}
                onChange={(e) => setRow(i, "name", e.target.value)}
                placeholder={translate("Header-Name")}
                spellCheck={false}
                className="pa-mini-input"
              />
              <input
                value={row.value}
                onChange={(e) => setRow(i, "value", e.target.value)}
                placeholder={translate("Value")}
                spellCheck={false}
                title={overridden ? translate("Overridden") : row.name.trim() in builtin ? translate("Registry default") : ""}
                className="pa-mini-input"
                style={overridden ? { borderColor: "rgba(251, 191, 36, 0.45)" } : undefined}
              />
              <button
                type="button"
                title={translate("Remove header")}
                onClick={() => setRows((prev) => (prev.length > 1 ? prev.filter((_, idx) => idx !== i) : [{ name: "", value: "" }]))}
                className="pa-mini is-danger"
              >
                <span className="material-symbols-outlined">delete</span>
              </button>
            </div>
          );
        })}
      </div>

      <div className="pa-card-foot">
        <span className="pa-foot-hint">{translate("Overrides only — registry defaults still apply")}</span>
        <div className="flex items-center gap-2">
          <button type="button" disabled={saving} onClick={resetToBuiltin} className="pa-btn pa-btn-ghost">
            {translate("Reset")}
          </button>
          <button type="button" disabled={saving} onClick={save} className="pa-btn pa-btn-primary">
            {saving ? translate("Saving...") : translate("Save")}
          </button>
        </div>
      </div>
    </section>
  );
}

CustomConfigCard.propTypes = {
  providerId: PropTypes.string.isRequired,
};
