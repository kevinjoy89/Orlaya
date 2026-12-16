import { translate } from "@/i18n/runtime";

// Only show fields user actually cares about
const FIELD_SCHEMA = {
  mode:             { label: "Mode",       format: (v) => v },
  defaultModel:     { label: "Model",      format: (v) => v, mono: true },
  baseUrl:          { label: "Endpoint",   format: (v) => v, isLink: true, mono: true },
  costPerQuery:     { label: "Cost / call", format: (v) => v === 0 ? "Free" : `$${v.toFixed(4)}` },
  pricingUrl:       { label: "Pricing",    format: () => "View pricing", isLink: true },
  freeTier:         { label: "Free tier",  format: (v) => v },
  freeMonthlyQuota: { label: "Free quota",  format: (v) => v === 0 ? "—" : v >= 999999 ? "Unlimited" : `${v.toLocaleString()} / mo` },
  searchTypes:      { label: "Types",      format: (v) => v.join(", ") },
  formats:          { label: "Formats",    format: (v) => v.join(", ") },
  maxMaxResults:    { label: "Max results", format: (v) => v },
  maxCharacters:    { label: "Max chars",  format: (v) => v.toLocaleString() },
};

export default function ProviderInfoCard({ config, provider, title = "Provider Info" }: any) {
  if (!config) return null;

  const rows = Object.entries(FIELD_SCHEMA)
    .filter(([key]) => config[key] !== undefined && config[key] !== null && config[key] !== "")
    .map(([key, schema]) => ({
      key,
      label: schema.label,
      value: schema.format(config[key]),
      isLink: (schema as any).isLink,
      mono: (schema as any).mono,
      raw: config[key],
    }));

  const signupUrl = provider?.notice?.apiKeyUrl || provider?.website;
  const noticeText = provider?.notice?.text;

  return (
    <section className="pa-card">
      <div className="pa-card-head">
        <div className="pa-card-heading">
          <h3 className="pa-card-title">{translate(title)}</h3>
        </div>
        {signupUrl && (
          <div className="pa-card-actions">
            <a
              href={signupUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="pa-btn"
            >
              <span className="material-symbols-outlined">open_in_new</span>
              {translate("Get API Key")}
            </a>
          </div>
        )}
      </div>
      <dl className="pa-detail-list">
        {rows.map((r) => (
          <div key={r.key} className="pa-detail-row">
            <dt>{translate(r.label)}</dt>
            <dd>
              {r.isLink ? (
                <a href={r.raw} target="_blank" rel="noopener noreferrer" className={r.mono ? "font-mono" : ""}>
                  {translate(r.value)}
                </a>
              ) : (
                <span className={r.mono ? "font-mono" : ""}>{r.mono ? r.value : translate(r.value)}</span>
              )}
            </dd>
          </div>
        ))}
        {noticeText && (
          <div className="pa-detail-row">
            <dt>{translate("Notice")}</dt>
            <dd className="is-wrap">{translate(noticeText)}</dd>
          </div>
        )}
      </dl>
    </section>
  );
}
