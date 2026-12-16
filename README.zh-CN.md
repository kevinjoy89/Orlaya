<div align="center">

# Orlaya

**实验性、本地优先的跨平台桌面 AI 网关与供应商控制台**

[English](./README.md) | 简体中文

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Release](https://img.shields.io/github/v/release/kevinjoy89/orlaya?include_prereleases)](https://github.com/kevinjoy89/orlaya/releases)
[![Platform](https://img.shields.io/badge/Platform-macOS%20%7C%20Windows%20%7C%20Linux-lightgrey.svg)](https://github.com/kevinjoy89/orlaya/releases)

</div>

---

**Orlaya** 源于个人日常工作流，是一个实验性、本地优先的跨平台桌面 AI 网关与供应商控制台。它把基于 Tauri v2（Rust）的原生桌面界面与随包分发的 Node.js 26 LTS `/v1` 网关打包成独立安装包（支持 macOS / Windows / Linux），无需提前安装系统 Node.js 或 Docker。

网关与控制台源码位于仓库根目录（`src/`、`engine/`、`tests/`），桌面壳层位于 `desktop-tauri/`（Tauri v2 + Node.js sidecar）。界面用词规范见 [GLOSSARY.md](./GLOSSARY.md)。

---

## ✨ 核心能力

- **本地 `/v1` 接入与 API Key 访问控制**：仅绑定在 `127.0.0.1` 回环地址（默认端口 `20128`，被占用时自动顺延），支持按 Key 限制可用模型组合与模型，覆盖对话、消息、Responses、多模态与模型目录接口。
- **供应商管理**：统一配置上游供应商、自定义节点、API Key 与 OAuth 连接；内置限流自动重试（`429` / `503` / `529`）、`reasoning_effort` 钳制以及 `models.dev` 费率同步（带离线兜底）。
- **实验性配额与状态可见性**：在「配额查询」页面集中查看各供应商余额、配额窗口与每日签到状态，支持可选的浏览器登录态同步、定时签到与本机 Agent 配额只读采集。
- **用量分析与本地成本账本**：在本地 SQLite 中持久留存网关请求日志与 Token 消耗，支持参考成本与渠道成本对比、USD/CNY 展示切换，以及可选的本地会话汇总视图。
- **模型组合、测速与排障工具**：内置**模型组合**、**模型测速**（Rust 原生高精度延迟/TTFT/TPS 压测）、**Agent 速配**与**实时日志**，全部可从侧边栏直达。
- **原生桌面体验与本地数据安全**：集成托盘常驻、开机自启、单实例互斥、英文 / 简体中文 / 繁体中文界面、应用内 SHA-256 校验更新、`~/.orlaya` 属主权限隔离（`0700`/`0600`）、口令加密导出导入（`scrypt` + `AES-256-GCM`）及可选出站 DLP 脱敏。

---

## ⚠️ 定位与支持边界

使用前请了解以下现实边界：

- **个人开源实验，无 SLA**：本项目从个人自用工作流演化并开源，不提供云端托管服务、企业级技术支持或长期可用性承诺；适合个人探索与日常辅助，不建议作为关键生产环境依赖。
- **核心维护聚焦**：作者的维护重心集中在 Tauri 桌面壳层、本地 `/v1` 网关、本地数据安全与构建发布链路。
- **实验性第三方适配器**：第三方供应商适配、浏览器登录态同步、自动签到以及本机 Agent 配额读取依赖上游网页结构、非公开接口或第三方客户端本地存储布局，随时可能因上游改版失效，仅按尽力而为与社区 PR 共建方式维护。
- **风险自担与合规声明**：使用非官方接口、浏览器登录态同步或自动签到可能违反相关服务商的服务条款或触发账号风控限制，开启或使用相关功能需自行承担风险。Orlaya 不会也不提供任何绕过验证码（CAPTCHA）、WAF 或反爬校验的功能。
- **安装包暂未购买商业签名**：预编译安装包目前无苹果/微软付费代码签名与公证，首次启动会触发系统的常规未知开发者安全提示。

---

## 🚀 安装与下载

### 方式一：下载预编译安装包（推荐）

前往 [GitHub Releases](https://github.com/kevinjoy89/orlaya/releases) 下载对应平台的安装包：

- **macOS**：Apple Silicon（`arm64`）/ Intel（`x64`）— `.dmg`
- **Windows（`x64`）**：安装程序（`.exe`）/ 绿色便携版（`.zip`）
- **Linux（`x64`）**：`.deb` / `.tar.gz`

每个 Release 均附带 `checksums.txt`，包含全部安装包的 SHA-256 校验和。

macOS 用户下载后将 **Orlaya** 拖入「应用程序（Applications）」即可使用。

> **Linux 提示**：`.deb` 包声明了 `libwebkit2gtk-4.1-0` 和 `libatomic1` 依赖；若使用 `.tar.gz`，请自行安装 `libwebkit2gtk-4.1-0`、`libatomic1` 及常规 GTK 3 运行环境。

> **macOS Gatekeeper 首次打开提示**：
> 个人开源项目未购买苹果开发者证书（无公证），macOS 会弹出安全提示，可通过以下任一方式放行（仅首次需要）：
> 1. 在「应用程序」中 **按住 Control（右键）点击 Orlaya → 打开 → 弹窗中点击「打开」**；
> 2. 或打开「系统设置 → 隐私与安全性 → 安全性」，点击对应拦截记录的「仍要打开」。

### 方式二：从源码构建

前置要求：Node.js 22.12+（推荐 Node.js 26 LTS）与 **npm 11+**、稳定 Rust 工具链，以及各平台 Tauri 构建依赖（macOS 需 Xcode Command Line Tools；Windows 需 MSVC Build Tools + WebView2；Linux 需 WebKitGTK 4.1 开发包）。

```bash
git clone https://github.com/kevinjoy89/orlaya.git
cd Orlaya

# 安装壳层依赖并构建内嵌网关（Vite 控制台 + Node 负载）
npm --prefix desktop-tauri install
npm --prefix desktop-tauri run gateway:build

# 打包当前平台的安装包
cd desktop-tauri
npx tauri build --bundles dmg     # macOS；Windows 用 nsis，Linux 用 deb
```

`tauri build` 会自动运行 `scripts/stage-sidecar.mjs`，下载、校验并暂存锁定版本的 Node.js sidecar。构建产物位于 `src-tauri/target/release/bundle/`。

---

## 💡 日常使用

| 操作 | 行为 |
| --- | --- |
| **启动 Orlaya** | 网关就绪后在原生窗口中直接展示控制台 |
| **关闭窗口** | 默认隐藏到系统托盘并保持本地网关运行；可在「设置 → 通用」中切换为退出、隐藏到托盘（保留 Dock）或隐藏到托盘（移除 Dock） |
| **系统托盘** | macOS / Windows 左键点击唤出窗口，右键打开菜单（Linux 请使用右键菜单）；悬停可查看当前监听端口 |
| **开机自启** | 在「设置 → 通用」中开关 |
| **退出应用** | 托盘右键 → 退出，安全回收网关与子进程 |

---

## 🔌 API 接入地址

桌面控制台与本地兼容 API 共用同一回环端口：

```text
Endpoint:  http://127.0.0.1:20128/v1
API Key:   在「API 接入」页面中复制
```

- **端口顺延**：若 `20128` 已被占用，Orlaya 会自动顺延探测后续最多 50 个可用端口，绝不强杀占用进程。
- **本地绑定**：默认严格绑定 `127.0.0.1`，不对外网或局域网暴露。

---

## 📂 数据目录

| 平台 | 网关数据目录（`DATA_DIR`） | 应用数据目录（WebView 存储与缓存） |
| --- | --- | --- |
| macOS | `~/.orlaya`（数据库：`~/.orlaya/db/data.sqlite`） | `~/Library/WebKit/com.orlaya.desktop` / `~/Library/Caches/com.orlaya.desktop` |
| Windows | `%USERPROFILE%\.orlaya` | `%LOCALAPPDATA%\com.orlaya.desktop` |
| Linux | `~/.orlaya` | `~/.local/share/com.orlaya.desktop` |

可通过 `DATA_DIR` 覆盖网关数据目录。应用数据目录只存放可重建的 WebView 缓存，不含网关数据库。

**完全卸载**：托盘退出应用 → 删除应用程序 → 删除 `~/.orlaya`（以及上表中的 WebView 缓存目录）。

---

## 🛠️ 本地开发与测试

**桌面壳层**：
```bash
npm --prefix desktop-tauri install
npm --prefix desktop-tauri run gateway:build
npm --prefix desktop-tauri run dev
```

**类型检查、Lint 与测试套件**：
```bash
npm install
npx tsc --noEmit
npx eslint .
cd tests && npm install && npx vitest run
```

**桌面壳层验证脚本**：
```bash
cd desktop-tauri
npm run verify:guard
npm run verify:shell
npm run verify:updater-shim
```

贡献规范与细节请参阅 [CONTRIBUTING.md](./CONTRIBUTING.md)、[GLOSSARY.md](./GLOSSARY.md) 与 [desktop-tauri/README.md](./desktop-tauri/README.md)。

---

## 🤝 致谢

本项目受到以下开源项目的启发：

1. **[momijineko/llm-retry-proxy](https://github.com/momijineko/llm-retry-proxy)**

---

## 📄 开源许可证

本项目采用 **[MIT License](./LICENSE)** 开源。
- Copyright (c) 2026 kevinjoy89 and contributors.
