import { Link } from "react-router";
import PropTypes from "prop-types";
import ProviderIcon from "@/shared/components/ProviderIcon";
import Toggle from "@/shared/components/Toggle";
import { cn } from "@/shared/utils/cn";
import { getProviderIconSrc } from "@/shared/utils/providerIcon";
import {
  OPENAI_COMPATIBLE_PREFIX,
  ANTHROPIC_COMPATIBLE_PREFIX,
} from "@/shared/constants/providers";
import { resolveProviderStatus } from "../utils";

type ProviderTileStats = {
  connected?: number;
  error?: number;
  total?: number;
  errorCode?: string | number | null;
  errorTime?: string | null;
  allDisabled?: boolean;
};

type ProviderTileProps = {
  providerId: string;
  provider: {
    id?: string;
    name?: string;
    color?: string;
    textIcon?: string;
    noAuth?: boolean;
    apiType?: string;
  };
  stats: ProviderTileStats;
  kind?: string;
  isNoAuth?: boolean;
  isCustom?: boolean;
  iconSrc?: string;
  onToggle?: (enabled: boolean) => void;
};

/**
 * Compact provider card: icon, name, connection badge and status share one row
 *
 * @param {object} props component props
 * @param {string} props.providerId provider id
 * @param {object} props.provider provider config
 * @param {object} props.stats connection stats
 * @param {string} [props.kind] service kind, used for the detail link
 * @param {boolean} [props.isNoAuth] whether the provider needs no auth
 * @param {boolean} [props.isCustom] whether the provider is custom
 * @param {string} [props.iconSrc] overrides the default icon path
 * @param {Function} [props.onToggle] enable/disable callback
 * @return {JSX.Element} provider card
 */
export default function ProviderTile({
  providerId,
  provider,
  stats,
  kind = "llm",
  isNoAuth,
  isCustom,
  iconSrc,
  onToggle,
}: ProviderTileProps) {
  const {
    error = 0,
    total = 0,
    errorCode = null,
    errorTime = null,
    allDisabled = false,
  } = stats || {};

  const noAuth = isNoAuth ?? !!provider?.noAuth;
  const hasError = error > 0 && !allDisabled;

  // Status priority: error > disabled > ready > no connection > normal
  const { tone, label, connected } = resolveProviderStatus(stats, noAuth);

  const toneDot = {
    ok: "bg-success",
    danger: "bg-danger",
    muted: "bg-surface-3",
  }[tone];
  const toneText = {
    ok: "text-success",
    danger: "text-danger",
    muted: "text-text-muted",
  }[tone];

  // Compatible endpoints share a fixed icon per protocol, not per provider id
  const resolveIconSrc = () => {
    if (providerId.startsWith(OPENAI_COMPATIBLE_PREFIX)) {
      return provider?.apiType === "responses"
        ? "/providers/oai-r.png"
        : "/providers/oai-cc.png";
    }
    if (providerId.startsWith(ANTHROPIC_COMPATIBLE_PREFIX)) {
      return "/providers/anthropic-m.png";
    }
    return getProviderIconSrc(providerId);
  };

  return (
    <div
      className={cn(
        "group flex min-w-0 items-center gap-2 rounded-xl border bg-surface px-2.5 py-2",
        "transition-colors hover:border-border-hover hover:bg-bg-alt",
        hasError ? "border-danger-border" : "border-border",
        allDisabled && "opacity-60",
      )}
    >
      <Link
        to={`/dashboard/providers/${providerId}?kind=${kind}`}
        className="flex min-w-0 flex-1 items-center gap-2"
      >
        <div
          className="size-7 shrink-0 rounded-lg flex items-center justify-center"
          style={{
            backgroundColor: `${provider?.color?.length > 7 ? provider.color : (provider?.color ?? "#888888") + "15"}`,
          }}
        >
          <ProviderIcon
            src={iconSrc ?? resolveIconSrc()}
            alt={provider?.name}
            size={18}
            className="object-contain max-w-[18px] max-h-[18px]"
            fallbackText={provider?.textIcon || providerId.slice(0, 2).toUpperCase()}
            fallbackColor={provider?.color}
          />
        </div>

        <span className="min-w-0 truncate text-[13px] font-semibold text-text-main">
          {provider?.name}
        </span>

        {isCustom && (
          <span className="shrink-0 rounded-md bg-surface-2 px-1.5 py-0.5 text-[10px] font-medium text-text-muted">
            Custom
          </span>
        )}

        {connected > 0 && !allDisabled && (
          <span
            className="shrink-0 inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-surface-3 px-1.5 text-[10px] font-semibold tabular-nums text-text-muted"
            title={`${connected} connections`}
          >
            {connected}
          </span>
        )}

        <span
          className={cn("ml-auto flex shrink-0 items-center gap-1.5 text-[11px]", toneText)}
          title={hasError && errorCode ? `Error: ${errorCode}` : undefined}
        >
          <span className={cn("size-1.5 rounded-full", toneDot)} />
          {label}
          {hasError && errorTime && (
            <span className="text-text-subtle">· {errorTime}</span>
          )}
        </span>
      </Link>

      {total > 0 && (
        <span className="shrink-0">
          <Toggle
            size="sm"
            checked={!allDisabled}
            onChange={(next) => onToggle?.(next)}
            title={allDisabled ? "Enable provider" : "Disable provider"}
            aria-label={allDisabled ? "Enable provider" : "Disable provider"}
          />
        </span>
      )}
    </div>
  );
}

ProviderTile.propTypes = {
  providerId: PropTypes.string.isRequired,
  provider: PropTypes.shape({
    id: PropTypes.string,
    name: PropTypes.string,
    color: PropTypes.string,
    textIcon: PropTypes.string,
    noAuth: PropTypes.bool,
  }).isRequired,
  stats: PropTypes.shape({
    connected: PropTypes.number,
    error: PropTypes.number,
    total: PropTypes.number,
    errorCode: PropTypes.string,
    errorTime: PropTypes.string,
    allDisabled: PropTypes.bool,
  }).isRequired,
  kind: PropTypes.string,
  isNoAuth: PropTypes.bool,
  isCustom: PropTypes.bool,
  iconSrc: PropTypes.string,
  onToggle: PropTypes.func,
};
