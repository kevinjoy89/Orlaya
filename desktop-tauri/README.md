# Orlaya Tauri 壳层（desktop-tauri/）

## 进程拓扑

```
Orlaya（Rust / Tauri 主进程）
├── 窗口 → 系统 webview 加载 http://127.0.0.1:<port>
├── 托盘 / 菜单 / 自启 / 单实例 / 更新      ← src/shell/、src/updater/
└── sidecar：随包分发的 Node.js 可执行文件
        └── 跑 <resource>/gateway/server/custom-server.js
                └── Vite 静态控制台 + node:http API 网关
```

关键设计：**使用系统 webview**（macOS WKWebView / Windows WebView2 / Linux WebKit2GTK），**网关由随包分发的 Node.js 26 LTS 托管**。

## 模块边界（wave 2 并行实施的接口契约）

`src/` 只允许以下归属，**每个文件只有一个 owner**：

| 路径 | Owner | 内容 |
| :--- | :--- | :--- |
| `src/main.rs` | Lead | 入口：建窗口、拉起 sidecar、注册 shell/updater 的 init |
| `src/gateway.rs` | Lead | sidecar 生命周期：定位可执行文件、spawn（`--port` / `DATA_DIR` / `HOSTNAME` / `ORLAYA_PANEL_GUARD`）、就绪探测、**孤儿回收**、退出清理 |
| `src/guard.rs` | Lead | 面板守卫令牌：每次启动随机生成，注入子进程环境 + webview UA/头 |
| `src/shell/**` / `src-tauri/assets/tray-*.png` | shell owner | 托盘、自启、单实例、应用菜单、右键菜单、快捷键、设置模态 IPC；托盘图（`tray-template.png` = macOS 模板，`tray-color.png` = Win/Linux 同轮廓品牌橙，两张必须同 alpha，测试钉住） |
| `src/updater/**` | updater owner | 检查/下载/校验/调起安装器，事件名与 payload 必须与面板既有契约一致 |
| `tauri.conf.json` / `capabilities/**` / `icons/**` | packaging owner | 打包配置、capability、产物命名、CI 接线 |

### 必须由 `main.rs` 调用的两个入口（wave 2 的实现方只许改自己那份）

```rust
// src/shell/mod.rs
pub fn init(app: &tauri::AppHandle) -> tauri::Result<()>;

// src/updater/mod.rs
pub fn init(app: &tauri::AppHandle) -> tauri::Result<()>;
```

两者都**不得**在 `init` 里阻塞启动；需要 I/O 的工作自己起任务。任何新依赖要在 `Cargo.toml` 里加，加之前先核对 Tauri 官方文档与 crate 版本。

## 硬约束

1. **面板守卫令牌必须随机**（每次启动生成）。固定值写在开源仓库里，任何本地进程都能伪造，因此不采用固定头。
2. **孤儿回收必须实测三条死亡路径**：正常退出、窗口关闭后托盘常驻、安装器强杀（Windows `TerminateProcess` 那一类）。Tauri ≥ 2.12.1 才有 `register_sidecar` / `cleanup_before_exit`，**版本不许放宽**。
3. **更新器事件名与 payload 不许改**（`shell:update-progress` 等），否则面板要跟着改。
4. **IPC 面最小化**：只暴露设置读写、更新三动作、打开设置模态。逐条对照 `desktop/preload.js:11-62` 的 12 个方法，写明保留或删除的理由。
5. 资源目录里放 **网关负载**（`build/gateway/server`，esbuild bundle + 静态资源 + 面板，无原生二进制）与 **Node 可执行文件**（哈希锁在 `tools/node-pin.json`，stage 后改名 `orlaya-node`）。**禁止**回退到系统 PATH 的 node 或 `latest`。
6. 磁盘：本机余量只有 ~15 GiB，而 Tauri 首次构建要编译近千个 crate。`Cargo.toml` 的 profile 必须关掉 debug 符号（`debug = 0` / `strip = true`），`target/` 纳入清理。

## 与既有资产的关系（2026-11 旧框架与 Bun 移除后的现状）

- **Node 版本与哈希**：`tools/node-pin.json` + `tools/verify-node-pin.mjs`（构建期校验，失败即中止）；历史 Bun pin 见 `baseline/pre-nextjs-removal` tag
- **网关负载**：由 `tools/build-server.mjs` 产出（Vite 面板 + esbuild bundle + 运行时包）
- **更新器行为**：`desktop/updater/*.js` 是**参照实现**，行为等价表见 task-3 的交付
- **The evidence trail**：启动门禁（`tools/gateway-spike.mjs`，`--runtime` 指定运行时）、OAuth 端到端（`tools/oauth-loopback-e2e.mjs`）
