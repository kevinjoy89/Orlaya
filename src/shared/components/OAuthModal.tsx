import { useState, useEffect, useRef, useCallback } from "react";
import PropTypes from "prop-types";
import { Modal, Button, Input } from "@/shared/components";
import { useCopyToClipboard } from "@/shared/hooks/useCopyToClipboard";

// Providers using the dynamic-port local callback proxy.
// Browser OAuth: popup → auto callback → auto exchange → poll-status.
const PROXY_OAUTH_PROVIDERS = new Set(["trae", "windsurf", "zed"]);

// Providers offering a paste-token fallback (import-token flow).
// UX warns if the IDE (which issues the token) is not installed.
const PASTE_TOKEN_PROVIDERS = {
  trae: {
    label: "Cloud-IDE-JWT",
    instructions:
      "Sign in at trae.ai (or solo.trae.ai), open DevTools → Network, copy the Cloud-IDE-JWT token from any request's Authorization header (~14-day lifetime).",
    placeholder: "Paste Cloud-IDE-JWT here...",
    ideName: "Trae",
    ideOptional: true, // token can be grabbed from DevTools without the IDE
  },
  windsurf: {
    label: "Windsurf API key",
    instructions:
      "In the Windsurf/VS Code IDE, run the \"Windsurf: Provide Auth Token\" command, then copy the displayed sk-ws-... key.",
    placeholder: "Paste sk-ws-... key here...",
    ideName: "Windsurf",
    ideOptional: false,
  },
};

/**
 * OAuth Modal Component
 * - Localhost: Auto callback via popup message
 * - Remote: Manual paste callback URL
 */
export default function OAuthModal({ isOpen, provider, providerInfo, onSuccess, onClose, oauthMeta, idcConfig }: any) {
  const [step, setStep] = useState("waiting"); // waiting | input | success | error
  const [authData, setAuthData] = useState(null);
  const [callbackUrl, setCallbackUrl] = useState("");
  const [error, setError] = useState(null);
  const [isDeviceCode, setIsDeviceCode] = useState(false);
  const [deviceData, setDeviceData] = useState(null);
  const [polling, setPolling] = useState(false);
  // trae/windsurf: choose between browser OAuth (proxy) and paste-token (import)
  const [authMode, setAuthMode] = useState("browser"); // "browser" | "paste-token"
  const [pasteToken, setPasteToken] = useState("");
  const [ideStatus, setIdeStatus] = useState(null);
  const popupRef = useRef(null);
  const pollingAbortRef = useRef(false);
  const openedRef = useRef(false);
  // Proxy-flow session ledger: which provider's proxy THIS modal session
  // started, and whether its stop was already sent. Every stop-proxy call is
  // gated on this — parent re-renders can never spam it, and a close stops
  // the owned proxy exactly once.
  const flowRef = useRef({ proxyStarted: false, proxyProvider: null, stopSent: false });
  // Parent callbacks are stored in refs so effect/callback identities stay
  // stable across parent re-renders (the page passes fresh inline closures).
  // Synced by the ref-sync effect below (placed after all callbacks are
  // defined); the open effect then depends only on stable primitives.
  const onSuccessRef = useRef(onSuccess);
  const onCloseRef = useRef(onClose);
  const isOpenRef = useRef(isOpen);
  const startOAuthFlowRef = useRef(null);
  const { copied, copy } = useCopyToClipboard();

  // State for client-only values to avoid hydration mismatch
  const [isLocalhost, setIsLocalhost] = useState(false);
  const [placeholderUrl, setPlaceholderUrl] = useState("/callback?code=...");
  const callbackProcessedRef = useRef(false);

  // Detect if running on localhost (client-side only)
  useEffect(() => {
    if (typeof window !== "undefined") {
      setIsLocalhost(
        window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1"
      );
      setPlaceholderUrl(`${window.location.origin}/callback?code=...`);
    }
  }, []);

  // Define all useCallback hooks BEFORE the useEffects that reference them

  // Exchange tokens
  const exchangeTokens = useCallback(async (code, state) => {
    if (!authData) return;
    try {
      const res = await fetch(`/api/oauth/${provider}/exchange`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          code,
          redirectUri: authData.redirectUri,
          codeVerifier: authData.codeVerifier,
          state,
          // Zed: thread the login attempt's system_id so the stored
          // connection keeps the id sent to zed.dev (see register-session).
          ...(authData.systemId ? { systemId: authData.systemId } : {}),
          ...(oauthMeta ? { meta: oauthMeta } : {}),
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setStep("success");
      onSuccessRef.current?.();
    } catch (err) {
      setError(err.message);
      setStep("error");
    }
  }, [authData, provider, oauthMeta]);

  const completeXaiManualCode = useCallback(async (code) => {
    if (!authData?.state) return;
    try {
      const res = await fetch("/api/oauth/xai/manual-code", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, state: authData.state }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      setStep("success");
      onSuccessRef.current?.();
    } catch (err) {
      setError(err.message);
      setStep("error");
    }
  }, [authData]);

  // Poll for device code token
  const startPolling = useCallback(async (deviceCode, codeVerifier, interval, extraData, deadlineMs) => {
    pollingAbortRef.current = false;
    setPolling(true);
    // Honor the upstream's expires_in when supplied (qoder sets 300s) so we
    // don't time out earlier than the device code itself. Default 120s
    // matches the prior behavior for providers that don't surface a value.
    const startedAt = Date.now();
    const deadline = startedAt + (Number.isFinite(deadlineMs) && deadlineMs > 0 ? deadlineMs : 120_000);

    while (Date.now() < deadline) {
      // Check if polling should be aborted
      if (pollingAbortRef.current) {
        console.log("[OAuthModal] Polling aborted");
        setPolling(false);
        return;
      }

      await new Promise((r) => setTimeout(r, interval * 1000));

      // Check again after sleep
      if (pollingAbortRef.current) {
        console.log("[OAuthModal] Polling aborted after sleep");
        setPolling(false);
        return;
      }

      try {
        const res = await fetch(`/api/oauth/${provider}/poll`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ deviceCode, codeVerifier, extraData }),
        });

        const data = await res.json();

        if (data.success) {
          pollingAbortRef.current = true; // Stop polling immediately
          setStep("success");
          setPolling(false);
          onSuccessRef.current?.();
          return;
        }

        if (data.error === "expired_token" || data.error === "access_denied" || data.fatal) {
          throw new Error(data.errorDescription || data.error);
        }

        if (data.error === "slow_down") {
          interval = Math.min(interval + 5, 30);
        }
      } catch (err) {
        setError(err.message);
        setStep("error");
        setPolling(false);
        return;
      }
    }

    setError("Authorization timeout");
    setStep("error");
    setPolling(false);
  }, [provider]);

  // Stop the proxy owned by THIS modal session, at most once. Re-renders,
  // repeated closes, and post-completion calls are all no-ops by construction.
  const stopOwnedProxy = useCallback(() => {
    const flow = flowRef.current;
    if (flow.proxyStarted && !flow.stopSent && flow.proxyProvider) {
      flow.stopSent = true;
      fetch(`/api/oauth/${flow.proxyProvider}/stop-proxy`).catch(() => {});
    }
  }, []);

  // Trae/Windsurf/Zed proxy OAuth flow: dynamic-port local callback → auto exchange.
  const startProxyFlow = useCallback(async (providerId) => {
    // 1. Start the local callback server (returns a dynamic port + callback URL).
    const startRes = await fetch(`/api/oauth/${providerId}/start-proxy`);
    const startData = await startRes.json();
    if (!startRes.ok || !startData.success || !startData.callbackUrl) {
      throw new Error(startData.reason || startData.error || `Failed to start ${providerId} callback server`);
    }
    // Take ownership immediately so a close during the remaining flight still
    // cleans this proxy up (via the close effect or the abort below).
    flowRef.current.proxyStarted = true;
    flowRef.current.proxyProvider = providerId;
    flowRef.current.stopSent = false;
    if (!isOpenRef.current) {
      stopOwnedProxy();
      return;
    }
    // 2. Build the authorize URL with redirect_uri = proxy callback URL.
    const authorizeUrl = new URL(`/api/oauth/${providerId}/authorize`, window.location.origin);
    authorizeUrl.searchParams.set("redirect_uri", startData.callbackUrl);
    const authRes = await fetch(authorizeUrl);
    const authData = await authRes.json();
    if (!authRes.ok) {
      stopOwnedProxy();
      throw new Error(authData.error);
    }
    if (!isOpenRef.current) {
      stopOwnedProxy();
      return;
    }
    // 3. Register the session so the proxy can match the incoming callback.
    //    Zed also passes code_verifier (encodes the RSA private key for decrypt)
    //    + systemId; sent via POST body so secrets never land in URL/query logs.
    const regBody = { state: authData.state };
    if (authData.codeVerifier) (regBody as any).codeVerifier = authData.codeVerifier;
    if (authData.systemId) (regBody as any).systemId = authData.systemId;
    const regRes = await fetch(`/api/oauth/${providerId}/register-session`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(regBody),
    });
    let regData = null;
    try {
      regData = await regRes.json();
    } catch {
      regData = null;
    }
    if (!regRes.ok || regData?.success === false) {
      stopOwnedProxy();
      throw new Error(regData?.error || "Failed to register login session; please retry");
    }
    if (!isOpenRef.current) return; // closed mid-flight: close effect owns cleanup now
    // 4. Open popup; proxy auto-exchanges on callback, modal polls poll-status.
    setAuthData({ ...authData, proxyProvider: providerId });
    setStep("waiting");
    popupRef.current = window.open(authData.authUrl, "oauth_popup", "width=600,height=700");
    if (!popupRef.current) setStep("input"); // popup blocked → fall back to manual paste
  }, [stopOwnedProxy]);

  // Start OAuth flow (plain function by design: it is only invoked from the
  // open effect via ref and from user actions, so memoization would only add
  // an identity that re-triggers effects on every parent re-render).
  const startOAuthFlow = async () => {
    if (!provider) return;
    try {
      setError(null);

      // Trae/Windsurf: proxy OAuth (browser mode) — handled by dedicated flow.
      // Paste-token mode is handled by handleManualSubmit (no /authorize call).
      if (PROXY_OAUTH_PROVIDERS.has(provider) && authMode === "browser") {
        await startProxyFlow(provider);
        return;
      }

      // Device code flow providers (must match oauth providers with flowType: "device_code")
      const deviceCodeProviders = [
        "github",
        "kiro",
        "kimi",
        "kimi-coding",
        "kilocode",
        "codebuddy-cn",
        "codebuddy-intl",
        "qoder",
        "qoder-cn",
        "grok-cli",
        "muse",
        "glm",
        "minimax-code",
        "minimax-code-global",
        "nous",
      ];
      if (deviceCodeProviders.includes(provider)) {
        setIsDeviceCode(true);
        setStep("waiting");

        const deviceCodeUrl = new URL(`/api/oauth/${provider}/device-code`, window.location.origin);
        if (provider === "kiro" && idcConfig?.startUrl) {
          deviceCodeUrl.searchParams.set("start_url", idcConfig.startUrl);
          if (idcConfig.region) {
            deviceCodeUrl.searchParams.set("region", idcConfig.region);
          }
          deviceCodeUrl.searchParams.set("auth_method", "idc");
        }
        const res = await fetch(deviceCodeUrl.toString());
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);

        setDeviceData(data);

        // Auto-open verification URL in new tab
        const verifyUrl = data.verification_uri_complete || data.verification_uri;
        if (verifyUrl) window.open(verifyUrl, "_blank", "noopener,noreferrer");

        // Pass extraData for Kiro (contains _clientId, _clientSecret) and
        // Qoder (contains _qoderMachineId / _qoderNonce — needed so mapTokens
        // can persist the machine id alongside the token).
        const extraData = provider === "kiro"
          ? {
              _clientId: data._clientId,
              _clientSecret: data._clientSecret,
              _region: data._region,
              _authMethod: data._authMethod,
              _startUrl: data._startUrl,
            }
          : (provider === "qoder" || provider === "qoder-cn")
          ? {
              _qoderNonce: data._qoderNonce,
              _qoderMachineId: data._qoderMachineId,
              _qoderVerifier: data.codeVerifier,
            }
          : (provider === "kimi" || provider === "kimi-coding")
          ? { _kimiDeviceId: data._kimiDeviceId }
          : provider === "glm"
          ? { _zcodePollToken: data._zcodePollToken }
          : (provider === "minimax-code" || provider === "minimax-code-global")
          ? { _minimaxPollByUser: data._minimaxPollByUser }
          : null;
        startPolling(
          // MiniMax's device-code variant returns no device_code: the token
          // endpoint is polled with the user_code itself.
          data.device_code || data.user_code,
          data.codeVerifier,
          data.interval || 5,
          extraData,
          // Use the upstream's expires_in if present so we don't time out
          // before the device code itself (qoder gives 300s).
          Number.isFinite(data.expires_in) && data.expires_in > 0
            ? data.expires_in * 1000
            : undefined,
        );
        return;
      }

      // Authorization code flow - build redirect URI (some providers require fixed ports)
      const appPort = window.location.port || (window.location.protocol === "https:" ? "443" : "80");
      let redirectUri;
      if (provider === "codex") {
        redirectUri = "http://localhost:1455/auth/callback";
      } else if (provider === "xai") {
        redirectUri = "http://127.0.0.1:56121/callback";
      } else {
        redirectUri = `http://localhost:${appPort}/callback`;
      }

      // Build authorize URL first to get codeVerifier/state for codex server-side mode
      const authorizeUrl = new URL(`/api/oauth/${provider}/authorize`, window.location.origin);
      authorizeUrl.searchParams.set("redirect_uri", redirectUri);
      if (oauthMeta) {
        Object.entries(oauthMeta).forEach(([k, v]) => { if (v) authorizeUrl.searchParams.set(k, String(v)); });
      }
      const res = await fetch(authorizeUrl.toString());
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      // Codex: start proxy with server-side session (auto-exchange) + fallback to channels
      let codexProxyActive = false;
      let codexServerSide = false;
      if (provider === "codex") {
        try {
          const proxyUrl = new URL(`/api/oauth/codex/start-proxy`, window.location.origin);
          proxyUrl.searchParams.set("app_port", appPort);
          proxyUrl.searchParams.set("state", data.state);
          proxyUrl.searchParams.set("code_verifier", data.codeVerifier);
          proxyUrl.searchParams.set("redirect_uri", redirectUri);
          const proxyRes = await fetch(proxyUrl.toString());
          const proxyData = await proxyRes.json();
          codexProxyActive = proxyData.success;
          codexServerSide = !!proxyData.serverSide;
        } catch {
          codexProxyActive = false;
        }
      }

      // xAI: same fixed-port server-side proxy pattern as codex (port 56121)
      let xaiProxyActive = false;
      let xaiServerSide = false;
      if (provider === "xai") {
        try {
          const proxyUrl = new URL(`/api/oauth/xai/start-proxy`, window.location.origin);
          proxyUrl.searchParams.set("app_port", appPort);
          proxyUrl.searchParams.set("state", data.state);
          proxyUrl.searchParams.set("code_verifier", data.codeVerifier);
          proxyUrl.searchParams.set("redirect_uri", redirectUri);
          const proxyRes = await fetch(proxyUrl.toString());
          const proxyData = await proxyRes.json();
          xaiProxyActive = proxyData.success;
          xaiServerSide = !!proxyData.serverSide;
          if (!xaiProxyActive && proxyData.reason === "port_busy") {
            throw new Error("Port 56121 in use; close the conflicting process and retry");
          }
        } catch (e) {
          if (e?.message) throw e;
          xaiProxyActive = false;
        }
      }

      setAuthData({ ...data, redirectUri, codexServerSide, xaiServerSide });

      // Take ownership of server-side proxies so close stops them exactly once
      // (replaces the per-provider stop branches; same behavior, one ledger).
      if ((provider === "codex" && codexProxyActive) || (provider === "xai" && xaiProxyActive)) {
        flowRef.current.proxyStarted = true;
        flowRef.current.proxyProvider = provider;
        flowRef.current.stopSent = false;
      }

      // Guard: device_code providers return authUrl:null from /authorize. Never window.open(null)
      // (browsers coerce it to the relative path ".../null").
      if (!data.authUrl) {
        if (data.flowType === "device_code") {
          throw new Error(
            `Provider ${provider} uses device-code login but is not wired in the OAuth modal device-code list`
          );
        }
        throw new Error("No authorization URL returned from OAuth provider");
      }

      if (provider === "codex" && codexProxyActive) {
        // Proxy active: callback will be handled server-side (auto-exchange) or via channels (fallback)
        setStep("waiting");
        popupRef.current = window.open(data.authUrl, "oauth_popup", "width=600,height=700");
        if (!popupRef.current) {
          setStep("input");
        }
      } else if (provider === "xai" && xaiProxyActive) {
        setStep("waiting");
        popupRef.current = window.open(data.authUrl, "oauth_popup", "width=600,height=700");
        if (!popupRef.current) {
          setStep("input");
        }
      } else if (!isLocalhost || provider === "codex" || provider === "xai") {
        // Non-localhost or proxy failed: manual input mode
        setStep("input");
        window.open(data.authUrl, "_blank");
      } else if (
        isLocalhost &&
        !PROXY_OAUTH_PROVIDERS.has(provider)
      ) {
        // 通用授权码回环（claude / gemini-cli / antigravity / gitlab / cline …）。
        //
        // 为什么不再开 popup 等三通道：桌面壳把跨域授权页交给系统浏览器（main.js 的
        // setWindowOpenHandler 对非网关源一律 deny + openExternal），window.open 返回
        // null；即使弹窗真被创建，面板在 127.0.0.1 而 redirect 落在 localhost，host 不同
        // 即不同 origin，postMessage / BroadcastChannel / localStorage 三条全部命中不了。
        // 于是这条路径过去实际退化成「复制 URL 手粘」。
        //
        // 现在：先把 state/PKCE/redirectUri/meta 登记到服务端，授权页照旧交给系统浏览器，
        // 回调由网关自己的 /callback **在服务端**完成换取并落库，这里只轮询结果。
        let registered = false;
        try {
          const reg = await fetch(`/api/oauth/${provider}/register-session`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              state: data.state,
              codeVerifier: data.codeVerifier,
              redirectUri,
              meta: oauthMeta ?? null,
              systemId: data.systemId ?? null,
            }),
          });
          const regData = await reg.json().catch(() => null);
          registered = reg.ok && regData?.success !== false;
        } catch {
          registered = false;
        }

        if (registered) {
          // proxyProvider 让既有的轮询 effect 接手（它会打 poll-status 并在 done/error 处停）
          setAuthData({ ...data, redirectUri, proxyProvider: provider });
          setStep("waiting");
          window.open(data.authUrl, "_blank"); // 系统浏览器/新标签页；返回 null 也无妨
        } else {
          // 登记失败 → 回落到今天的手粘路径，不能让用户卡在等待里
          setAuthData({ ...data, redirectUri });
          setStep("input");
          window.open(data.authUrl, "_blank");
        }
      } else {
        // Localhost (non-Codex/xAI): Open popup and wait for message
        setStep("waiting");
        popupRef.current = window.open(data.authUrl, "oauth_popup", "width=600,height=700");
        if (!popupRef.current) {
          setStep("input");
        }
      }
    } catch (err) {
      setError(err.message);
      setStep("error");
    }
  };

  // Sync latest props/flow into refs after every render (no dep array).
  // The open effect below then depends only on stable primitives.
  useEffect(() => {
    onSuccessRef.current = onSuccess;
    onCloseRef.current = onClose;
    isOpenRef.current = isOpen;
    startOAuthFlowRef.current = startOAuthFlow;
  });

  // Reset state and start OAuth when modal opens — exactly once per open.
  // Guarded by openedRef so StrictMode/effect re-runs never open extra tabs.
  useEffect(() => {
    if (!isOpen || !provider) return;
    if (openedRef.current) return;
    openedRef.current = true;
    setAuthData(null);
    setCallbackUrl("");
    setError(null);
    setIsDeviceCode(false);
    setDeviceData(null);
    setPolling(false);
    setAuthMode("browser");
    setPasteToken("");
    setIdeStatus(null);
    pollingAbortRef.current = false;
    flowRef.current = { proxyStarted: false, proxyProvider: null, stopSent: false };
    // Best-effort IDE detection for paste-token providers (Trae/Windsurf)
    if (PASTE_TOKEN_PROVIDERS[provider]) {
      fetch(`/api/oauth/${provider}/ide-status`)
        .then((r) => r.json())
        .then((data) => setIdeStatus(data))
        .catch(() => setIdeStatus({ installed: false, path: null }));
    }
    startOAuthFlowRef.current();
  }, [isOpen, provider]);

  // Cleanup when the modal closes: abort polling and stop the proxy THIS
  // session started, exactly once. Deps are stable primitives, so unrelated
  // parent re-renders cannot reach the stop call (previously every parent
  // render re-fired stop-proxy while the modal was closed).
  useEffect(() => {
    if (isOpen) return;
    pollingAbortRef.current = true;
    openedRef.current = false;
    stopOwnedProxy();
    flowRef.current = { proxyStarted: false, proxyProvider: null, stopSent: false };
  }, [isOpen, provider, stopOwnedProxy]);

  // Server-side proxy mode (codex/xai fixed-port + trae/windsurf dynamic-port):
  // poll status until the proxy auto-exchanges and saves the connection.
  useEffect(() => {
    const pollProvider = authData?.codexServerSide
      ? "codex"
      : authData?.xaiServerSide
        ? "xai"
        : authData?.proxyProvider
          ? authData.proxyProvider
          : null;
    if (!pollProvider || !authData?.state) return;
    if (callbackProcessedRef.current) return;
    let cancelled = false;
    const POLL_INTERVAL_MS = 1500;
    const MAX_ATTEMPTS = 200; // ~5 minutes
    let attempts = 0;

    const tick = async () => {
      if (cancelled || callbackProcessedRef.current) return;
      attempts += 1;
      try {
          const res = await fetch(`/api/oauth/${pollProvider}/poll-status?state=${encodeURIComponent(authData.state)}`);
        const data = await res.json();
        if (cancelled || callbackProcessedRef.current) return;
        if (data.status === "done") {
          callbackProcessedRef.current = true;
          setStep("success");
          onSuccessRef.current?.();
          return;
        }
        if (data.status === "error") {
          callbackProcessedRef.current = true;
          setError(data.error || "Authentication failed");
          setStep("error");
          return;
        }
      } catch {
        // Network error, keep polling
      }
      if (attempts >= MAX_ATTEMPTS) {
        callbackProcessedRef.current = true;
        setError("Authentication timeout");
        setStep("error");
        return;
      }
      setTimeout(tick, POLL_INTERVAL_MS);
    };
    setTimeout(tick, POLL_INTERVAL_MS);
    return () => { cancelled = true; };
  }, [authData]);

  // Listen for OAuth callback via multiple methods
  useEffect(() => {
    if (!authData) return;
    callbackProcessedRef.current = false; // Reset when authData changes

    // Handler for callback data - only process once
    const handleCallback = async (data) => {
      if (callbackProcessedRef.current) return; // Already processed

      const { code, token, state, error: callbackError, errorDescription } = data;

      if (callbackError) {
        callbackProcessedRef.current = true;
        setError(errorDescription || callbackError);
        setStep("error");
        return;
      }

      if (token || code) {
        callbackProcessedRef.current = true;
        await exchangeTokens(token || code, state);
      }
    };

    // Method 1: postMessage from popup
    const handleMessage = (event) => {
      // Allow messages from same origin or localhost (any port)
      const isLocalhost = event.origin.includes("localhost") || event.origin.includes("127.0.0.1");
      const isSameOrigin = event.origin === window.location.origin;
      if (!isLocalhost && !isSameOrigin) return;
      
      if (event.data?.type === "oauth_callback") {
        handleCallback(event.data.data);
      }
    };
    window.addEventListener("message", handleMessage);

    // Method 2: BroadcastChannel
    let channel;
    try {
      channel = new BroadcastChannel("oauth_callback");
      channel.onmessage = (event) => handleCallback(event.data);
    } catch (e) {
      console.log("BroadcastChannel not supported");
    }

    // Method 3: localStorage event
    const handleStorage = (event) => {
      if (event.key === "oauth_callback" && event.newValue) {
        try {
          const data = JSON.parse(event.newValue);
          handleCallback(data);
          localStorage.removeItem("oauth_callback");
        } catch (e) {
          console.log("Failed to parse localStorage data");
        }
      }
    };
    window.addEventListener("storage", handleStorage);

    // Also check localStorage on mount (in case callback already happened)
    try {
      const stored = localStorage.getItem("oauth_callback");
      if (stored) {
        const data = JSON.parse(stored);
        if (data.timestamp && Date.now() - data.timestamp < 30000) {
          handleCallback(data);
        }
        localStorage.removeItem("oauth_callback");
      }
    } catch {
      // localStorage may be unavailable or data may be malformed - ignore silently
    }

    return () => {
      window.removeEventListener("message", handleMessage);
      window.removeEventListener("storage", handleStorage);
      if (channel) channel.close();
    };
  }, [authData, exchangeTokens]);

  // Handle manual URL input
  const handleManualSubmit = async () => {
    try {
      setError(null);

      // Paste-token mode (Trae/Windsurf): token goes straight to /exchange
      if (authMode === "paste-token" && PASTE_TOKEN_PROVIDERS[provider]) {
        const token = pasteToken.trim();
        if (!token) throw new Error("Missing token");
        const res = await fetch(`/api/oauth/${provider}/exchange`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: token }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        setStep("success");
        onSuccessRef.current?.();
        return;
      }

      const input = callbackUrl.trim();

      // Trae/Windsurf/Zed proxy flow fallback (popup blocked): paste the full callback URL
      if (PROXY_OAUTH_PROVIDERS.has(provider) && input) {
        const res = await fetch(`/api/oauth/${provider}/exchange`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            code: input,
            state: authData?.state,
            // Zed manual fallback needs the same attempt material as the
            // automatic path (redirectUri + RSA verifier + system_id).
            ...(authData?.redirectUri ? { redirectUri: authData.redirectUri } : {}),
            ...(authData?.codeVerifier ? { codeVerifier: authData.codeVerifier } : {}),
            ...(authData?.systemId ? { systemId: authData.systemId } : {}),
          }),
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error);
        setStep("success");
        onSuccessRef.current?.();
        return;
      }

      // Detect raw JWT access token (starts with eyJ) — skip URL parsing
      if (input.startsWith("eyJ") && input.includes(".")) {
        await exchangeTokens(input, null);
        return;
      }

      if (provider === "xai" && input && !input.includes("://") && !input.includes("?") && !input.includes("code=")) {
        await completeXaiManualCode(input);
        return;
      }

      if (provider === "kimchi" && input && !input.includes("://") && !input.includes("?")) {
        await exchangeTokens(input, null);
        return;
      }

      const url = new URL(input);
      const code = url.searchParams.get("code");
      const token = url.searchParams.get("token");
      const state = url.searchParams.get("state");
      const errorParam = url.searchParams.get("error");

      if (errorParam) {
        throw new Error(url.searchParams.get("error_description") || errorParam);
      }

      if (!code && !token) {
        throw new Error(
          provider === "xai"
            ? "Paste the callback URL or copied xAI code"
            : provider === "kimchi"
              ? "No Kimchi token found in URL"
              : "No authorization code found in URL"
        );
      }

      await exchangeTokens(token || code, state);
    } catch (err) {
      setError(err.message);
      setStep("error");
    }
  };

  // Clear session on modal close + cleanup proxy (idempotent: the owned
  // proxy is stopped at most once across effect-close, button-close, and
  // Escape/backdrop-close — all funnel through here or the close effect).
  const handleClose = useCallback(() => {
    stopOwnedProxy();
    onCloseRef.current();
  }, [stopOwnedProxy]);

  if (!provider || !providerInfo) return null;
  const isXaiProvider = provider === "xai";
  const isKimchiProvider = provider === "kimchi";
  const deviceLoginUrl = deviceData?.verification_uri_complete || deviceData?.verification_uri || "";
  const modalTitle = isXaiProvider ? "Connect Grok Build OAuth" : `Connect ${providerInfo.name}`;
  const manualPlaceholder = isXaiProvider
    ? "http://127.0.0.1:56121/callback?code=... or copied code"
    : isKimchiProvider
      ? `${placeholderUrl.replace("code=...", "token=...")} or copied token`
      : placeholderUrl;

  return (
    <Modal
      isOpen={isOpen}
      title={modalTitle}
      subtitle="Browser authorization flow"
      icon="lock"
      onClose={handleClose}
      size="lg"
      className="pa-w-500"
      footer={
        <>
          <span className="pa-modal-note mr-auto">
            <span className="material-symbols-outlined">shield</span>
            Your password is never stored
          </span>
          <Button variant="ghost" size="sm" onClick={handleClose}>Later</Button>
          <Button
            size="sm"
            onClick={() => authData?.authUrl && window.open(authData.authUrl, "_blank", "noopener,noreferrer")}
            disabled={!authData?.authUrl}
          >
            Open browser
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {/* Proxy OAuth (trae/windsurf/zed): browser flow; paste-token only when configured */}
        {PROXY_OAUTH_PROVIDERS.has(provider) && (step === "waiting" || step === "input" || step === "error") && (
          <>
            {PASTE_TOKEN_PROVIDERS[provider] && (
              <div className="pa-mode-switch">
                <button
                  type="button"
                  className={authMode === "browser" ? "is-on" : ""}
                  onClick={() => { setAuthMode("browser"); setError(null); setStep("waiting"); startOAuthFlow(); }}
                >
                  <span className="material-symbols-outlined">public</span>
                  Sign in with browser
                </button>
                <button
                  type="button"
                  className={authMode === "paste-token" ? "is-on" : ""}
                  onClick={() => { setAuthMode("paste-token"); setError(null); setStep("input"); }}
                >
                  <span className="material-symbols-outlined">key</span>
                  Paste token
                </button>
              </div>
            )}

            {authMode === "browser" && (
              <>
                {step === "waiting" && (
                  <div className="pa-oauth-wait">
                    <span className="material-symbols-outlined animate-spin">progress_activity</span>
                    Waiting for browser authorization...
                  </div>
                )}
                {step === "input" && (
                  <>
                    <div className="pa-callout">
                      <span className="material-symbols-outlined">info</span>
                      <span className="pa-callout-desc">
                        Popup was blocked. After authorizing in the browser, paste the full callback URL here.
                      </span>
                    </div>
                    <div>
                      <span className="pa-field-label">Callback URL</span>
                      <div className="pa-input-wrap">
                        <input
                          type="text"
                          value={callbackUrl}
                          onChange={(e) => setCallbackUrl(e.target.value)}
                          placeholder="http://127.0.0.1:.../callback?..."
                        />
                        <button
                          type="button"
                          className="pa-inside-btn"
                          onClick={handleManualSubmit}
                          disabled={!callbackUrl}
                        >
                          Connect
                        </button>
                      </div>
                    </div>
                    <div className="pa-modal-actions">
                      <button type="button" className="pa-btn" onClick={handleClose}>
                        Cancel
                      </button>
                    </div>
                  </>
                )}
              </>
            )}

            {authMode === "paste-token" && PASTE_TOKEN_PROVIDERS[provider] && (
              <>
                {ideStatus && !ideStatus.installed && (
                  <div className={`pa-callout ${PASTE_TOKEN_PROVIDERS[provider].ideOptional ? "" : "is-warning"}`}>
                    <span className="material-symbols-outlined">info</span>
                    <span className="pa-callout-desc">
                      {PASTE_TOKEN_PROVIDERS[provider].ideName} IDE not detected.
                      {PASTE_TOKEN_PROVIDERS[provider].ideOptional
                        ? " You can still grab the token from DevTools."
                        : ` Install ${PASTE_TOKEN_PROVIDERS[provider].ideName} IDE to get the token, or use "Sign in with browser".`}
                    </span>
                  </div>
                )}
                <div className="pa-callout">
                  <span className="material-symbols-outlined">key</span>
                  <span className="pa-callout-desc">{PASTE_TOKEN_PROVIDERS[provider].instructions}</span>
                </div>
                <div>
                  <span className="pa-field-label">{PASTE_TOKEN_PROVIDERS[provider].label}</span>
                  <div className="pa-input-wrap">
                    <input
                      type="text"
                      value={pasteToken}
                      onChange={(e) => setPasteToken(e.target.value)}
                      placeholder={PASTE_TOKEN_PROVIDERS[provider].placeholder}
                    />
                    <button
                      type="button"
                      className="pa-inside-btn"
                      onClick={handleManualSubmit}
                      disabled={!pasteToken}
                    >
                      Connect
                    </button>
                  </div>
                </div>
                <div className="pa-modal-actions">
                  <button type="button" className="pa-btn" onClick={handleClose}>
                    Cancel
                  </button>
                </div>
              </>
            )}
          </>
        )}

        {/* Waiting + manual paste (non-device-code, non-proxy): three-step aurora layout */}
        {(step === "waiting" || step === "input") && !isDeviceCode && !PROXY_OAUTH_PROVIDERS.has(provider) && (
          <>
            <div className="pa-oauth-steps">
              <div className="pa-oauth-step">
                <span className="pa-step-num">1</span>
                <div>
                  <div className="pa-step-title">Sign in to {providerInfo.name} in your browser</div>
                  <div className="pa-step-desc">
                    The authorization page opens in your default browser and returns here when you are done.
                  </div>
                </div>
              </div>
              <div className="pa-oauth-step">
                <span className="pa-step-num">2</span>
                <div>
                  <div className="pa-step-title">Approve access for Orlaya</div>
                  <div className="pa-step-desc">
                    Only the scopes needed to call models are requested, and you can revoke them at any time.
                  </div>
                </div>
              </div>
              <div className="pa-oauth-step">
                <span className="pa-step-num">3</span>
                <div>
                  <div className="pa-step-title">The connection is created automatically</div>
                  <div className="pa-step-desc">
                    Once approved, the credential shows up in the list and runs a connectivity test.
                  </div>
                </div>
              </div>
            </div>

            <div className="pa-oauth-box">
              <span className="material-symbols-outlined">globe</span>
              <span>{authData?.authUrl || "Waiting for the authorization URL..."}</span>
              <button
                type="button"
                className="pa-oauth-copy"
                onClick={() => copy(authData?.authUrl, "auth_url")}
                disabled={!authData?.authUrl}
                title="Copy link"
              >
                <span className="material-symbols-outlined">
                  {copied === "auth_url" ? "check" : "content_copy"}
                </span>
              </button>
            </div>

            {step === "waiting" && (
              <div className="pa-oauth-wait">
                <span className="material-symbols-outlined animate-spin">progress_activity</span>
                Waiting for authorization in your browser...
              </div>
            )}

            <div className="pa-divider" />

            <div>
              <span className="pa-field-label">Or paste the callback URL</span>
              <div className="pa-input-wrap">
                <input
                  type="text"
                  value={callbackUrl}
                  onChange={(e) => setCallbackUrl(e.target.value)}
                  placeholder={manualPlaceholder}
                />
                <button
                  type="button"
                  className="pa-inside-btn"
                  onClick={handleManualSubmit}
                  disabled={!callbackUrl}
                >
                  Connect
                </button>
              </div>
              <div className="pa-test-status">
                <span className="material-symbols-outlined">info</span>
                {isXaiProvider
                  ? "Paste the callback URL or the code xAI shows you"
                  : isKimchiProvider
                    ? "Paste the callback URL or the token from your browser"
                    : "After approving, copy the full URL from your browser address bar"}
              </div>
            </div>
          </>
        )}

        {/* Device Code Flow - Waiting */}
        {step === "waiting" && isDeviceCode && deviceData && (
          <>
            <div className="pa-oauth-steps">
              <div className="pa-oauth-step">
                <span className="pa-step-num">1</span>
                <div>
                  <div className="pa-step-title">Open the login URL in your browser</div>
                  <div className="pa-step-desc">
                    The provider shows a one-time code that ties this device to your account.
                  </div>
                </div>
              </div>
              <div className="pa-oauth-step">
                <span className="pa-step-num">2</span>
                <div>
                  <div className="pa-step-title">Enter the code below</div>
                  <div className="pa-step-desc">
                    Paste it on the provider page to approve access for Orlaya.
                  </div>
                </div>
              </div>
              <div className="pa-oauth-step">
                <span className="pa-step-num">3</span>
                <div>
                  <div className="pa-step-title">The connection is created automatically</div>
                  <div className="pa-step-desc">
                    This window keeps polling and closes itself once approval lands.
                  </div>
                </div>
              </div>
            </div>

            <div className="pa-oauth-box">
              <span className="material-symbols-outlined">globe</span>
              <span>{deviceLoginUrl || "Waiting for the login URL..."}</span>
              <button
                type="button"
                className="pa-oauth-copy"
                onClick={() => copy(deviceLoginUrl, "login_url")}
                disabled={!deviceLoginUrl}
                title="Copy link"
              >
                <span className="material-symbols-outlined">
                  {copied === "login_url" ? "check" : "content_copy"}
                </span>
              </button>
              <button
                type="button"
                className="pa-oauth-copy"
                onClick={() => window.open(deviceLoginUrl, "_blank", "noopener,noreferrer")}
                disabled={!deviceLoginUrl}
                title="Open in browser"
              >
                <span className="material-symbols-outlined">open_in_new</span>
              </button>
            </div>

            {deviceData.user_code && (
              <div className="pa-device-code">
                <span className="pa-field-label">One-time code</span>
                <div className="pa-device-code-row">
                  <code className="pa-device-code-value">{deviceData.user_code}</code>
                  <button
                    type="button"
                    className="pa-inside-btn"
                    onClick={() => copy(deviceData.user_code, "user_code")}
                  >
                    {copied === "user_code" ? "Copied" : "Copy"}
                  </button>
                </div>
              </div>
            )}

            {polling && (
              <div className="pa-oauth-wait">
                <span className="material-symbols-outlined animate-spin">progress_activity</span>
                Waiting for authorization in your browser...
              </div>
            )}
          </>
        )}

        {/* Success Step */}
        {step === "success" && (
          <>
            <div className="pa-oauth-result">
              <div className="pa-oauth-result-ico">
                <span className="material-symbols-outlined">check_circle</span>
              </div>
              <div className="pa-oauth-result-title">Connected successfully</div>
              <p className="pa-oauth-result-desc">
                Your {providerInfo.name} account has been connected and a connectivity test has run.
              </p>
            </div>
            <div className="pa-divider" />
            <div className="pa-modal-actions">
              <button type="button" className="pa-btn pa-btn-primary" onClick={handleClose}>
                Done
              </button>
            </div>
          </>
        )}

        {/* Error Step */}
        {step === "error" && (
          <>
            <div className="pa-oauth-result">
              <div className="pa-oauth-result-ico is-error">
                <span className="material-symbols-outlined">error</span>
              </div>
              <div className="pa-oauth-result-title">Connection failed</div>
              <p className="pa-oauth-result-desc">{error}</p>
            </div>
            <div className="pa-divider" />
            <div className="pa-modal-actions">
              <button type="button" className="pa-btn" onClick={handleClose}>
                Cancel
              </button>
              <button type="button" className="pa-btn pa-btn-primary" onClick={startOAuthFlow}>
                Try again
              </button>
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

OAuthModal.propTypes = {
  isOpen: PropTypes.bool.isRequired,
  provider: PropTypes.string,
  providerInfo: PropTypes.shape({ name: PropTypes.string }),
  onSuccess: PropTypes.func,
  onClose: PropTypes.func.isRequired,
  /** Extra metadata passed to /authorize and /exchange (e.g. gitlab clientId/baseUrl) */
  oauthMeta: PropTypes.object,
  /** Optional Kiro IDC config for AWS IAM Identity Center device flow */
  idcConfig: PropTypes.shape({
    startUrl: PropTypes.string,
    region: PropTypes.string,
  }),
};
