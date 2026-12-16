import PropTypes from "prop-types";
import { CAPACITY_META } from "@/shared/constants/models";
import { translate } from '@/i18n/runtime';


// Format a raw context-window token count into the short badge the aurora card
// shows (128K / 1M). Unknown or non-numeric values render nothing.
function formatContextWindow(value: any) {
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0) return "";
  if (num >= 1000000) {
    const millions = num / 1000000;
    return `${Number.isInteger(millions) ? millions : millions.toFixed(1)}M`;
  }
  if (num >= 1000) return `${Math.round(num / 1000)}K`;
  return String(num);
}

export default function ModelRow({
  model,
  fullModel,
  alias,
  copied,
  onCopy,
  testStatus,
  isCustom,
  isFree,
  onDeleteAlias,
  onTest,
  isTesting,
  onDisable,
  onDelete,
  onEditCaps,
  caps,
  thinkingSuffix,
}: any) {
  const displayModel = thinkingSuffix ? fullModel + "(" + thinkingSuffix + ")" : fullModel;

  const iconColor = testStatus === "ok"
    ? "#34d399"
    : testStatus === "error"
      ? "#fb7185"
      : undefined;

  const iconName = testStatus === "ok" ? "check_circle" : testStatus === "error" ? "cancel" : "smart_toy";

  const contextLabel = formatContextWindow(caps?.contextWindow);
  const maxOutputLabel = formatContextWindow(caps?.maxOutput);
  const isStt = model?.type === "stt";

  return (
    <div className="pa-model-card">
      <div className="pa-model-top">
        <span className="pa-model-ico" style={iconColor ? { color: iconColor } : undefined}>
          <span className="material-symbols-outlined">{iconName}</span>
        </span>
        <div className="min-w-0">
          <code className="pa-model-name" title={displayModel}>{displayModel}</code>
          {model.name && <div className="pa-model-desc" title={model.name}>{model.name}</div>}
        </div>
      </div>

      <div className="pa-model-meta">
        {caps?.reasoning && (
          <span className="pa-tag-sm pa-tag-green" title={translate(CAPACITY_META.reasoning.desc)}>
            {translate("Reasoning")}
          </span>
        )}
        {caps?.vision && (
          <span className="pa-tag-sm pa-tag-blue" title={translate(CAPACITY_META.vision.desc)}>
            {translate("Vision")}
          </span>
        )}
        {isStt && (
          <span className="pa-tag-sm pa-tag-amber" title={translate("Speech to text")}>
            {translate("STT")}
          </span>
        )}
        {contextLabel && !isStt && (
          <span className="pa-tag-sm" title={translate(`${caps.contextWindow} tokens context window`)}>{contextLabel}</span>
        )}
        {maxOutputLabel && !isStt && (
          <span className="pa-tag-sm" title={translate(`${caps.maxOutput} max output tokens`)}>{translate(`${maxOutputLabel} out`)}</span>
        )}
        {isFree && <span className="pa-tag-sm pa-tag-green">{translate("Free")}</span>}
        {isCustom && <span className="pa-tag-sm pa-tag-violet">{translate("Custom")}</span>}
        {alias && <span className="pa-tag-sm" title={alias}>{translate("Alias")}</span>}
        {testStatus === "error" && <span className="pa-tag-sm pa-tag-rose">{translate("Error")}</span>}
      </div>

      <div className="pa-model-actions">
        {onTest && (
          <button
            type="button"
            onClick={onTest}
            disabled={isTesting}
            title={isTesting ? translate("Testing...") : translate("Test model")}
          >
            <span className="material-symbols-outlined" style={isTesting ? { animation: "spin 1s linear infinite" } : undefined}>
              {isTesting ? "progress_activity" : "science"}
            </span>
          </button>
        )}
        <button
          type="button"
          onClick={() => onCopy(displayModel, "model-" + model.id)}
          title={copied === "model-" + model.id ? translate("Copied!") : translate("Copy model name")}
        >
          <span className="material-symbols-outlined">
            {copied === "model-" + model.id ? "check" : "content_copy"}
          </span>
        </button>
        {onEditCaps && (
          <button
            type="button"
            onClick={onEditCaps}
            title={translate("Edit model capabilities")}
          >
            <span className="material-symbols-outlined">tune</span>
          </button>
        )}
        {isCustom ? (
          <button type="button" onClick={onDeleteAlias} title={translate("Remove custom model")}>
            <span className="material-symbols-outlined">close</span>
          </button>
        ) : (
          <>
            {onDisable && (
              <button type="button" onClick={onDisable} title={translate("Disable this model")}>
                <span className="material-symbols-outlined">visibility_off</span>
              </button>
            )}
            {onDelete && (
              <button type="button" onClick={onDelete} title={translate("Delete this model")}>
                <span className="material-symbols-outlined">close</span>
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
}

ModelRow.propTypes = {
  model: PropTypes.shape({
    id: PropTypes.string.isRequired,
    name: PropTypes.string,
    type: PropTypes.string,
  }).isRequired,
  fullModel: PropTypes.string.isRequired,
  alias: PropTypes.string,
  copied: PropTypes.string,
  onCopy: PropTypes.func.isRequired,
  testStatus: PropTypes.oneOf(["ok", "error"]),
  isCustom: PropTypes.bool,
  isFree: PropTypes.bool,
  onDeleteAlias: PropTypes.func,
  onTest: PropTypes.func,
  isTesting: PropTypes.bool,
  onDisable: PropTypes.func,
  onDelete: PropTypes.func,
  onEditCaps: PropTypes.func,
  caps: PropTypes.object,
  thinkingSuffix: PropTypes.string,
};
