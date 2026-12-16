<div align="center">

# Orlaya

**An experimental, local-first desktop AI gateway and provider console**

English | [简体中文](./README.zh-CN.md)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/github/v/release/kevinjoy89/orlaya?include_prereleases)](https://github.com/kevinjoy89/orlaya/releases)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey.svg)](https://github.com/kevinjoy89/orlaya/releases)

</div>

---

**Orlaya** is an experimental, local-first, cross-platform desktop AI gateway and provider console built from a personal workflow. It packages a native Tauri v2 desktop UI and a bundled Node.js 26 LTS `/v1` gateway into a standalone installer for macOS, Windows, and Linux — no system Node.js or Docker required.

The gateway and web console live in the repository root (`src/`, `engine/`, `tests/`); the desktop shell lives under `desktop-tauri/` (Tauri v2 + bundled Node.js sidecar). Interface terminology is documented in [GLOSSARY.md](./GLOSSARY.md).

---

## ✨ What Orlaya Focuses On

- **Local `/v1` Endpoint & API Key Access Control**: Exposes OpenAI- and Anthropic-compatible endpoints strictly on `127.0.0.1` (`20128` by default, with automatic port escalation), with per-key access restrictions across chat, messages, responses, multimodal, and model-catalog routes.
- **Provider Management**: Configure upstream providers, custom endpoints, API keys, and OAuth connections in one local console, with automatic retry (`429` / `503` / `529`), `reasoning_effort` clamping, and model pricing sync (`models.dev` with offline fallback).
- **Experimental Quota & Status Visibility**: View balances, quota windows, and daily check-in status across supported providers, with optional browser-session sync, scheduled check-ins, and read-only local agent quota inspection.
- **Local Usage & Cost Ledger**: Persists gateway request logs and usage metrics locally in SQLite with reference vs. channel cost tracking, USD/CNY display, and optional local session summaries.
- **Combos, Speedtest & Diagnostics**: Includes **Model Combos**, **Speedtest** (native Rust high-resolution latency/TTFT/TPS benchmark), and **Live Log** alongside the core console.
- **Native Desktop Shell & Local Data Security**: System tray residency, launch at login, single-instance guard, English / Simplified Chinese / Traditional Chinese UI, in-app update checks with SHA-256 verification, owner-only `~/.orlaya` storage (`0700`/`0600`), passphrase-encrypted config export/import (`scrypt` + `AES-256-GCM`), and optional outbound DLP redaction.

---

## ⚠️ Scope & Support Boundaries

Please read this before relying on Orlaya:

- **Personal project, no SLA**: Orlaya originated from a personal workflow and is shared as an open-source experiment. There is no cloud hosting service, no enterprise support, and no stability guarantee — it is suited for personal experimentation rather than critical production dependencies.
- **Maintenance boundary**: Core maintenance focuses on the Tauri desktop shell, local `/v1` gateway runtime, local data security, and the build/release pipeline.
- **Experimental third-party adapters**: Third-party provider adapters, browser-session sync, auto check-in, and local agent quota readers depend on upstream web pages, undocumented endpoints, or local client storage layouts. They may break at any time without notice and are maintained on a best-effort / community-PR basis.
- **Opt-in & Terms of Service risk**: Using unofficial endpoints, browser session sync, or automated check-in may violate a provider's Terms of Service or trigger account restrictions. You assume full responsibility when enabling or using those features. Orlaya does **not** bypass CAPTCHAs, WAF challenges, or anti-bot checks.
- **Unsigned desktop binaries**: Prebuilt installers are currently unsigned and un-notarized. macOS Gatekeeper and Windows SmartScreen will display standard unknown-publisher warnings on first launch.

---

## 🚀 Installation & Downloads

### Option 1: Download Pre-built Installers (Recommended)

Download the latest release from [GitHub Releases](https://github.com/kevinjoy89/orlaya/releases):

- **macOS**: Apple Silicon (`arm64`) / Intel (`x64`) — `.dmg`
- **Windows (`x64`)**: Installer (`.exe`) / Portable (`.zip`)
- **Linux (`x64`)**: `.deb` / `.tar.gz`

Each Release includes `checksums.txt` containing the SHA-256 checksum for every package.

On macOS, drag **Orlaya** into your `Applications` folder to start.

> **Linux note**: The `.deb` package declares `libwebkit2gtk-4.1-0` and `libatomic1`. If you use `.tar.gz`, install `libwebkit2gtk-4.1-0`, `libatomic1`, and the standard GTK 3 runtime manually.

> **macOS Gatekeeper notice**:
> Because this personal open-source project does not have a paid Apple Developer certificate, macOS Gatekeeper will warn on first launch:
> 1. In **Finder → Applications**, **Control-click (Right-click) Orlaya → Open → click Open**; or
> 2. Open **System Settings → Privacy & Security → Security** and click **Open Anyway**.
> Confirmation is only needed once per installation.

### Option 2: Build from Source

Prerequisites: Node.js 22.12+ (Node.js 26 LTS recommended) with **npm 11+**, a stable Rust toolchain, and Tauri platform build dependencies (Xcode Command Line Tools on macOS; MSVC Build Tools + WebView2 on Windows; WebKitGTK 4.1 dev packages on Linux).

```bash
git clone https://github.com/kevinjoy89/orlaya.git
cd Orlaya

# Install shell dependencies and build the bundled gateway (Vite console + Node payload)
npm --prefix desktop-tauri install
npm --prefix desktop-tauri run gateway:build

# Package an installer for the current platform
cd desktop-tauri
npx tauri build --bundles dmg     # macOS; use nsis on Windows, deb on Linux
```

`tauri build` runs `scripts/stage-sidecar.mjs` to download, verify, and stage the pinned Node.js sidecar before bundling. Installers are emitted under `src-tauri/target/release/bundle/`.

---

## 💡 Daily Usage

| Action | Behavior |
| --- | --- |
| **Launch Orlaya** | Opens the window with the embedded Orlaya console once the gateway is ready |
| **Close Window** | Hides the window to the system tray by default (keeps the gateway running); configurable in Settings → General (Quit / Hide to tray with Dock / Hide to tray without Dock) |
| **System Tray** | Left-click opens the window on macOS/Windows; right-click opens the tray menu (Linux uses the right-click menu). Hover on macOS/Windows to view the active gateway port |
| **Launch at Login** | Toggle in Settings → General |
| **Quit Orlaya** | Tray menu → Quit safely terminates the gateway and child processes |

---

## 🔌 Gateway Endpoint

The desktop UI and the local OpenAI/Anthropic-compatible API share one loopback port:

```text
Endpoint:  http://127.0.0.1:20128/v1
API Key:   Copy from API Access in the Orlaya console
```

- **Default Port `20128`**: Automatically probes subsequent ports (up to 50) if `20128` is already occupied, without killing existing processes.
- **Loopback Only**: Binds strictly to `127.0.0.1` by default and never exposes the gateway to the LAN unless explicitly published through a reverse proxy.

---

## 📂 Data Directories

| Platform | Gateway Data Directory (`DATA_DIR`) | App Data Directory (WebView storage & cache) |
| --- | --- | --- |
| macOS | `~/.orlaya` (SQLite DB: `~/.orlaya/db/data.sqlite`) | `~/Library/WebKit/com.orlaya.desktop` / `~/Library/Caches/com.orlaya.desktop` |
| Windows | `%USERPROFILE%\.orlaya` | `%LOCALAPPDATA%\com.orlaya.desktop` |
| Linux | `~/.orlaya` | `~/.local/share/com.orlaya.desktop` |

`DATA_DIR` overrides the gateway data directory. The app data directory only holds rebuildable WebView state and cache.

**Uninstall**: Quit from the tray → remove the application → remove `~/.orlaya` (and the WebView cache directory above if desired).

---

## 🛠️ Local Development & Testing

**Desktop shell**:
```bash
npm --prefix desktop-tauri install
npm --prefix desktop-tauri run gateway:build
npm --prefix desktop-tauri run dev
```

**Typecheck, lint, and Vitest regression gate**:
```bash
npm install
npx tsc --noEmit
npx eslint .
cd tests && npm install && npx vitest run
```

**Desktop shell verification scripts**:
```bash
cd desktop-tauri
npm run verify:guard
npm run verify:shell
npm run verify:updater-shim
```

See [CONTRIBUTING.md](./CONTRIBUTING.md), [GLOSSARY.md](./GLOSSARY.md), and [desktop-tauri/README.md](./desktop-tauri/README.md) for contribution guidelines and architecture details.

---

## 🤝 Acknowledgements

This project draws inspiration from open-source work including:

1. **[momijineko/llm-retry-proxy](https://github.com/momijineko/llm-retry-proxy)**

---

## 📄 License

Licensed under the **[MIT License](./LICENSE)**.
- Copyright (c) 2026 kevinjoy89 and contributors.
