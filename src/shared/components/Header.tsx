import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "react-router";
import PropTypes from "prop-types";
import ProviderIcon from "@/shared/components/ProviderIcon";
import NavIcon, { isNavIconName } from "@/shared/components/icons/NavIcon";
import { useHeaderSearchStore } from "@/store/headerSearchStore";
import { AI_PROVIDERS } from "@/shared/constants/config";
import { getProviderIconSrc } from "@/shared/utils/providerIcon";
import { translate } from "@/i18n/runtime";

const getPageInfo = (pathname) => {
  if (!pathname) return { title: "", description: "", breadcrumbs: [] };

  // Provider detail page: /dashboard/providers/[id]
  const providerMatch = pathname.match(/\/providers\/([^/]+)$/);
  if (providerMatch) {
    const providerId = providerMatch[1];
    // AI_PROVIDERS covers every registry category — OAUTH/APIKEY alone miss
    // freeTier entries like OpenRouter and the header falls back to the list
    // page title on their detail pages.
    const providerInfo = AI_PROVIDERS[providerId];
    if (providerInfo) {
      return {
        title: providerInfo.name,
        description: "",
        breadcrumbs: [
          { label: "Providers", href: "/dashboard/providers" },
          {
            label: providerInfo.name,
            image: getProviderIconSrc(providerInfo.id),
          },
        ],
      };
    }
  }

  if (pathname.includes("/providers"))
    return {
      title: "Providers",
      description:
        "Manage model, media and retrieval providers in one place",
      icon: "providers",
      breadcrumbs: [],
    };
  if (pathname.includes("/combos"))
    return {
      title: "Model Combos",
      description: "Manage model combos and vision/audio fallback pools",
      icon: "combos",
      breadcrumbs: [],
    };
  if (pathname.includes("/speedtest"))
    return {
      title: "Speedtest",
      description: "Native microsecond physical clock LLM benchmark",
      icon: "speedtest",
      breadcrumbs: [],
    };
  if (pathname.includes("/usage"))
    return {
      title: "Usage Analytics",
      description:
        "Monitor your API usage, token consumption, and request logs",
      icon: "usage",
      breadcrumbs: [],
    };
  if (pathname.includes("/auth-files"))
    return {
      title: "Auth Files",
      description: "Map provider credentials stored in the local database",
      icon: "vpn_key",
      breadcrumbs: [],
    };
  if (pathname.includes("/quota-query"))
    return {
      title: "Quota Query",
      description:
        "Experimental · track provider quotas and local agent limits (may break when upstream changes)",
      icon: "quota",
      breadcrumbs: [],
    };
  if (pathname.includes("/token-optimizer"))
    return {
      title: "Token Optimizer",
      description: "Compress prompts and outputs to save tokens",
      icon: "optimizer",
      breadcrumbs: [],
    };
  if (pathname.includes("/endpoint"))
    return {
      title: "API Access",
      description: "API access address and keys",
      icon: "api",
      breadcrumbs: [],
    };
  if (pathname.includes("/profile"))
    return {
      title: "Gateway Settings",
      description: "Manage your preferences",
      icon: "settings",
      breadcrumbs: [],
    };
  if (pathname.includes("/live-log"))
    return {
      title: "Live Log",
      description: "Live server console output",
      icon: "livelog",
      breadcrumbs: [],
    };
  if (pathname === "/dashboard")
    return {
      title: "API Access",
      description: "API access address and keys",
      icon: "api",
      breadcrumbs: [],
    };
  return { title: "", description: "", breadcrumbs: [] };
};

export default function Header({ onMenuClick, showMenuButton = true }: any) {
  const pathname = useLocation().pathname;
  const [displayName, setDisplayName] = useState("");
  const [loginMethod, setLoginMethod] = useState("");

  // Memoize page info to prevent unnecessary recalculations
  const pageInfo = useMemo(() => getPageInfo(pathname), [pathname]);
  const { title, description, icon, breadcrumbs } = pageInfo;

  useEffect(() => {
    let cancelled = false;

    async function loadAuthStatus() {
      try {
        const res = await fetch("/api/auth/status", { cache: "no-store" });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled) {
          setDisplayName(data?.displayName || data?.samlName || data?.samlEmail || data?.oidcName || data?.oidcEmail || "");
          setLoginMethod(data?.loginMethod || "");
        }
      } catch {
        if (!cancelled) {
          setDisplayName("");
          setLoginMethod("");
        }
      }
    }

    loadAuthStatus();
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <header className="shrink-0 px-6 lg:px-10 pt-3 pb-2 border-b border-border-subtle bg-surface/60 backdrop-blur-xl lg:bg-transparent lg:backdrop-blur-none z-20">
      {/* Same width container + horizontal padding as the page canvas in
          DashboardLayout, so the header edge and the content edge stay on one
          vertical line at any window width. */}
      <div className="mx-auto flex w-full max-w-7xl items-center justify-between gap-3">
        {/* Mobile menu button */}
        <div className="flex items-center gap-3 lg:hidden shrink-0">
          {showMenuButton && (
            <button
              onClick={onMenuClick}
              className="text-text-main hover:text-primary transition-colors"
            >
              <span className="material-symbols-outlined">menu</span>
            </button>
          )}
        </div>

        {/* Page title with breadcrumbs */}
        <div className="flex flex-col min-w-0 flex-1">
          {breadcrumbs.length > 0 ? (
            <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
              {breadcrumbs.map((crumb, index) => (
                <div
                  key={`${crumb.label}-${crumb.href || "current"}`}
                  className={`items-center gap-1.5 sm:gap-2 min-w-0 ${
                    index < breadcrumbs.length - 1 ? "hidden sm:flex shrink-0" : "flex flex-1"
                  }`}
                >
                  {index > 0 && (
                    <span className="material-symbols-outlined text-text-muted text-base hidden sm:inline">
                      chevron_right
                    </span>
                  )}
                  {crumb.href ? (
                    <Link
                      to={crumb.href}
                      className="text-text-muted hover:text-primary transition-colors truncate"
                    >
                      {translate(crumb.label)}
                    </Link>
                  ) : (
                    <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                      {crumb.image && (
                        <ProviderIcon
                          src={crumb.image}
                          alt={crumb.label}
                          size={28}
                          className="object-contain rounded max-w-[24px] max-h-[24px] sm:max-w-[28px] sm:max-h-[28px] shrink-0"
                          fallbackText={crumb.label.slice(0, 2).toUpperCase()}
                        />
                      )}
                      <h1 className="text-base lg:text-2xl font-semibold text-text-main tracking-tight truncate">
                        {translate(crumb.label)}
                      </h1>
                    </div>
                  )}
                </div>
              ))}
            </div>
          ) : title ? (
            <div>
              <div className="flex items-center gap-2">
                {icon &&
                  (isNavIconName(icon) ? (
                    <NavIcon name={icon} size={24} className="text-primary shrink-0" />
                  ) : (
                    <span className="material-symbols-outlined text-primary text-xl lg:text-2xl">
                      {icon}
                    </span>
                  ))}
                <h1 className="text-base lg:text-2xl font-semibold tracking-tight truncate">
                  {translate(title)}
                </h1>
              </div>
              {description && (
                <p className="hidden lg:block text-sm text-text-muted truncate">
                  {translate(description)}
                </p>
              )}
            </div>
          ) : null}
        </div>

        {/* Right actions */}
        <div className="flex items-center gap-1 shrink-0">
          {displayName && (loginMethod === "OIDC" || loginMethod === "SAML") && (
            <div
              className="hidden sm:flex items-center max-w-[220px] px-3 py-1.5 rounded-full border border-border bg-surface/70 text-xs text-text-muted truncate"
              title={displayName}
            >
              <span className="material-symbols-outlined text-[14px] mr-1.5 text-primary">person</span>
              <span className="truncate">{displayName}</span>
              <span className="ml-2 shrink-0 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-primary">
                {loginMethod}
              </span>
            </div>
          )}
          <HeaderSearch />
        </div>
      </div>
    </header>
  );
}

function HeaderSearch() {
  const visible = useHeaderSearchStore((s) => (s as any).visible);
  const query = useHeaderSearchStore((s) => (s as any).query);
  const placeholder = useHeaderSearchStore((s) => (s as any).placeholder);
  const setQuery = useHeaderSearchStore((s) => (s as any).setQuery);

  if (!visible) return null;

  return (
    <div className="relative w-[160px] sm:w-[220px]">
      <span className="material-symbols-outlined absolute left-2 top-1/2 -translate-y-1/2 text-text-muted text-[16px] pointer-events-none">
        search
      </span>
      <input
        type="text"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={placeholder}
        className="w-full h-8 pl-7 pr-7 rounded-lg border border-border bg-surface/60 text-sm focus:outline-none focus:border-primary/50 transition-colors"
      />
      {query && (
        <button
          type="button"
          onClick={() => setQuery("")}
          className="absolute right-1 top-1/2 -translate-y-1/2 text-text-muted hover:text-text-main p-0.5 rounded"
          aria-label="Clear search"
        >
          <span className="material-symbols-outlined text-[16px]">close</span>
        </button>
      )}
    </div>
  );
}

Header.propTypes = {
  onMenuClick: PropTypes.func,
  showMenuButton: PropTypes.bool,
};
