# 快捷面板验收记录

本文件记录快捷面板（托盘/菜单栏呼出的受限窗口）的跨平台集成验收结果：验收矩阵、性能实测、实机覆盖范围、安全回归与已知限制。验收在集成分支上执行，环境为 macOS（Apple Silicon），使用 debug 构建的真实二进制与真实网关 sidecar。

> 当前记录以临时快捷面板为准。面板每次显示都贴靠触发图标，隐藏后复用窗口，验收证据区分浏览器渲染、壳层自动化和 macOS 实机行为。

复跑方式：先 `npm --prefix desktop-tauri run gateway:build` 生成负载，再把二进制与 `orlaya-node` 放进非软链目录（`/tmp` 是符号链接，Tauri 会拒绝启动 sidecar），然后逐场景执行。

```bash
node desktop-tauri/scripts/verify-shell.mjs --bin <非软链目录>/Orlaya --scenario A6 --timeout 150
```

## 一、验收矩阵

工单编号与 GitHub issue 一一对应；「证据」列给出可复跑的测试文件或场景。

| 工单 | 验收重点 | 结果 | 证据 |
| --- | --- | --- | --- |
| T01 托盘点击 | 按配置目标直接执行，重复点击幂等，菜单重建后仍生效 | 历史集成证据，当前 GUI 未执行 | `verify-shell --scenario A5` 的历史日志、`shell::tray` 的单元测试；当前脚本契约由 `quick-panel-shell.test.ts` 验证 |
| T02 基础窗口 | 按需创建、复用不重建、失焦收起、Esc 分层、登录过期与离线降级、外部导航拒绝、最小 ACL | 历史集成证据，当前 GUI 未执行 | `verify-shell --scenario A6` 的历史 passed=12 日志、`tests/unit/quick-panel-*` |
| T03 定位与高度 | 图标所在显示器、工作区几何、内容高度自适应、离屏恢复 | 当前源码/单测证据，Windows 未实机 | 历史 `verify-shell --scenario A7`（passed=4）、Rust 与面板单测 |
| T04 设置分组 | 「菜单栏与托盘」位于用量之下、面板收起、关闭返回主窗口、主窗口隐藏时直达 tray、旧配置升级、三语 | 当前源码/单测证据，真实桌面未执行 | 历史 `verify-shell --scenario A8`（passed=3）、`tests/unit/tray-settings-*`、`shell-settings-i18n` |
| T05 全局快捷键 | 默认不绑定、可绑定/改绑/解绑、重启恢复、冲突回滚保留旧绑定、与托盘共用 toggle | 当前源码/单测证据，物理按键未验证 | 历史 `verify-shell --scenario A10`（passed=8）与快捷键单测 |
| T06 双数据源概览 | 双源互斥不叠加、切换不写回、总 Token=输入+输出、失败数、缓存命中率、加载/错误/空态 | 当前源码/自动化证据 | `tests/unit/quick-panel-overview-*`、`usage-tray-summary`、`agent-usage-tray-summary` |
| T07 成本与计价 | 参考成本、渠道成本与折扣、可比较数、缺价不当 0、缺汇率保留原币、显示币种 | 当前源码/自动化证据 | `tests/unit/quick-panel-cost-*`、`usage-costs`、`usage-cost-display`、`usage-exchange-rates` |
| T08 趋势与排行 | 24 小时桶与本地日分桶、空缺补零、三维度联动、维度回退与记忆 | 当前源码/自动化证据 | `tests/unit/quick-panel-usage-*`（含 `usage-model`、`usage-summary`） |
| T09 刷新与缓存 | 身份+筛选键控缓存、并发合并、旧响应丢弃、失败保留旧值与时间、登录失效清空、收起停轮询 | 当前源码/自动化证据 | `tests/unit/quick-panel-refresh-*`、`quick-panel-cache`、`quick-panel-refresh-simulation` |
| T10 供应商与本地额度 | 阈值 0/10/30 边界、排序、重置/到期/永久/未知、账户脱敏、限频刷新 | 当前源码/自动化证据 | `tests/unit/quick-panel-quota-*` |
| T11 关注额度 | 默认关注启用可获额度项、星标持久化、最低剩余额度取最小值、未知不扩大范围、概览最多三项提醒 | 当前源码/自动化证据 | `tests/unit/quick-panel-watchlist-*`（含 scenario） |
| T12 菜单栏指标 | 五种指标、未知清空标题不为 0、成本遵循显示币种、最低额度遵循关注范围、非 macOS 隐藏 | 历史壳层证据，菜单栏外观未实机核对 | 历史 `verify-shell --scenario A9`（passed=6）、`tray-settings-metric` |
| T13 异常提醒与通知 | 五类提示各带恢复入口、默认关闭、仅升级提醒、同级抑制、权限拒绝、恢复再布防、脱敏文案 | 历史壳层证据，真实 GUI 未执行 | 历史 `verify-shell --scenario A11`（passed=8）、`quick-panel-alerts-*` |
| T14 实时请求观察 | 脱敏汇总、401、SSE 断线保留与重订阅去重、耗时统计 | 当前源码/自动化证据 | `tests/unit/quick-panel-routing-*` |
| T15 回退链路追踪 | 按真实请求关联尝试、并发隔离、零 Token 失败保留、仅内存 100 条淘汰、重启清空、无追踪不推断 | 当前源码/自动化证据 | `tests/unit/quick-panel-routing-trace-*`、`routing-trace-memory-feed` |
| T16 跨平台验收 | 状态 fixture、规格清理、macOS 证据和 Windows/Linux 可执行范围验证 | 自动化证据完成，macOS GUI/Windows/Linux 实机未执行 | `tests/fixtures/quick-panel-scenarios.ts`、`tests/unit/quick-panel-acceptance-fixtures.test.tsx`、本文件和 `verify-shell` |

证据边界：

- 历史集成记录覆盖 A1–A11 的真实二进制链路。它们来自此前可运行的集成环境，不能作为本次 macOS GUI 验收的替代证据。
- 当前源码与自动化证据包括 fixture、组件、壳层单测、类型检查、ESLint、Vitest、回归门禁、Rust 测试和截图几何检查。具体数字以 ticket 08 的实际运行记录为准。
- 本次未执行 macOS GUI selftest、真实桌面交互或截图。现有 Orlaya 实例占用单实例锁，因此本次不把 A6 或其他真实桌面场景标为通过。
- Windows 和 Linux 实机、交叉编译以及平台上的真实视觉验收仍未执行。

自动化证据摘要（ticket 08 记录）：

```text
TypeScript、ESLint、Vitest、回归门禁、Rust 和截图几何检查：见 ticket 08 的实际运行结果
macOS GUI selftest、真实桌面交互与截图：本次未执行
Windows/Linux 实机与交叉编译：未执行
```

## 二、状态复现入口

开发与测试使用 `tests/fixtures/quick-panel-scenarios.ts` 中的公开 fixture，并通过现有面板组件渲染 seam 验证用户可见状态。fixture 名称与覆盖范围如下。

| Fixture | 覆盖状态 | 观察入口 |
| --- | --- | --- |
| `quotaDepleted` | 额度耗尽 | 额度提醒行的 `depleted` 状态 |
| `noData` | 无数据 | 概览空态及用量分析入口 |
| `refreshFailed` | 刷新失败 | 保留上次成功数据并显示失败提示 |
| `gatewayOffline` | 网关离线 | 面板离线降级和恢复入口 |
| `sessionExpired` | 登录过期 | 清理受保护数据并显示登录入口 |
| `routingFallback` | 路由回退 | 真实尝试顺序、脱敏账户和最终成功状态 |

正式快捷面板不读取场景参数，不渲染场景选择器、模拟主题控件或模拟托盘条。`quick-panel-acceptance-fixtures.test.tsx` 同时检查这些边界。

## 三、性能实测

测量点在面板自检里：冷启动从托盘 toggle 开始，分别记到「窗口可见」与「页面 URL 就绪」（后者作为「可接受输入」的可观测代理）；重开从 toggle 开始记到复用窗口重新可见。四次独立冷启动采样：

| 采样 | 冷启动·窗口可见 | 冷启动·页面就绪 | 重开·可见 |
| --- | --- | --- | --- |
| 1 | 102 ms | 442 ms | 4 ms |
| 2 | 106 ms | 698 ms | 3 ms |
| 3 | 92 ms | 504 ms | 65 ms |
| 4 | 103 ms | 454 ms | 3 ms |

对照验收预算：冷启动 ≤ 800 ms（最差 698 ms），重开 ≤ 150 ms（最差 65 ms）。窗口本身在约 100 ms 内可见，剩余时间花在页面资源与框架初始化上。

`TIMING` 日志随自检一起输出，复跑可原样对照：

```text
[selftest][quick-panel] TIMING cold_visible=102ms cold_page=442ms warm_visible=4ms
```

另有一组八次采样，把网关启动与点击后的打开过程分开计时，更接近「首次触发到可交互」的语义：

| 阶段 | 区间 |
| --- | --- |
| 网关注就绪 | 6–32 ms |
| 点击 → 窗口可见 | 43–104 ms |
| 点击 → 页面 URL 就绪 | 153–313 ms |
| 点击 → 页面报告会话态（可交互代理） | 247–433 ms |
| 重开 → 可见 | 2–26 ms |

「页面报告会话态」是比 URL 就绪更严格的可交互代理：页面已经完成首次数据装载并可以把焦点交给输入。四组数据都在预算内。

## 四、实机覆盖范围

| 项目 | macOS（Apple Silicon） | Windows | Linux |
| --- | --- | --- | --- |
| 自动化测试与类型检查 | 通过 | 未实机（仅按代码路径与平台分支推断） | 未实机（同上） |
| 壳层自检 A5–A11 | 通过 | 未实机 | 未实机 |
| 托盘/菜单栏渲染与明暗主题 | 部分：自检驱动真实托盘验证标题与图标，未做外观截图核对 | 未实机 | 未实机 |
| 多显示器定位（A7） | 通过 | 未实机 | 未实机 |
| 全局快捷键物理按键 | **未验证**：注册、解绑、触发均走真实系统调用并断言 `is_registered`，但模拟物理组合键需要宿主辅助功能权限，本环境不具备 | 未验证 | 未验证 |
| 系统通知投递 | 通过（自检用 recording transport 避免打扰本机通知中心；真实授权状态另经 `UNUserNotificationCenter` 读取） | 未验证 | 未验证 |
| 手动关闭系统通知后的回归 | **未验证**：自动化只能读取授权状态，无法替用户改动系统设置 | — | — |

此前集成记录中的真实二进制与真实网关证据覆盖 A1 更新对话框、A2 打开更新设置、A3 退出、A4 仅信号退出、A5 托盘点击、A6 面板生命周期、A7 定位与高度、A8 设置直达、A9 菜单栏指标、A10 全局快捷键、A11 异常通知；每个场景收尾都断言壳退出、`orlaya-node` 消失、端口释放与 `.gateway.pid` 清理。本次 ticket 08 在当前环境重新尝试 A6 时检测到现有 Orlaya 实例占用单实例 socket，未终止该进程，故没有把本次运行记为新的实机通过证据。

界面渲染证据在 `docs/plans/quick-panel-acceptance/`：概览、用量、额度、路由、路由尝试序列与设置托盘分组共十二张，覆盖浅色与深色。截图取自浏览器形态，数据写入临时 `DATA_DIR` 的模拟库，只证明界面渲染、信息层级与两套主题的对比度，**不作为真实数据或壳内行为的证据**；设置弹窗的托盘分组在浏览器里只能读到「正在读取壳层设置」，与「未做壳内外观核对」的结论一致。截图尺寸、拍摄来源与保留的历史图见下节。

### 截图尺寸与来源

- 窗口几何：面板窗口为 468 逻辑像素宽，高度随内容变化、最多 728（卡片 420 宽 + 每侧 24 像素阴影余量）；截图按同一窗口尺寸设置 `deviceScaleFactor=2`，宽度固定为 936（468 逻辑像素 @2x），高度随页面内容在约 914–1456 之间，卡片在图中仍是 420 宽，圆角、1px 边框与外阴影都落在 24 像素余量内。
- 覆盖范围：概览、用量、路由各拍浅色与深色；额度只拍浅色，且因浏览器形态的模拟库既没有供应商账户也没有本地 Agent 快照而停在空态。
- 拍摄方式：`tools/capture-quick-panel.mjs` 通过 CDP 驱动无头 Chromium，登录临时网关后设置视口、语言、浅/深主题并逐页截图；每页先用页面的 `qp-measuring` 布局测量卡片自然高度，再按 `min(728, 卡片高度 + 48)` 调整视口，使窗口高度与实机的内容测量一致；窗口外层的青绿底色取自原型桌面，只用于显出透明窗口里的卡片圆角与阴影。
- 数据来源：临时 `DATA_DIR` 中写入合成的 `usageHistory`、`usageDaily`、`requestDetails`、`routingOutcomes` 与 `agent_usage_events`，使概览能展示大字号总量、参考成本、24 小时趋势与模型排行；数据不含真实账号、密钥或请求正文。
- 已知边界：窗口透明与阴影目前只有浏览器形态截图与单元测试证据，当前 ticket 08 未能新增真实 macOS 壳层截图或交互证据（现有实例占用单实例锁）；Windows 与 Linux 透明路径未实机验证。
- 保留旧图：`panel-routing-list.png` 与 `panel-routing-trace-{light,dark}.png` 是路由请求卡片化（T20）之前、按 920 宽旧视口拍摄的历史证据，`settings-tray-{light,dark}.png` 是主窗口设置页的托盘分组而不是快捷面板窗口；两者都无法在 468 宽、内容驱动的面板几何下复现，因此保留并在此说明来源。
- 复核：`node tools/check-quick-panel-acceptance.mjs` 从 Rust 的 `PANEL_WIDTH`/`PANEL_SHADOW_MARGIN` 与 CSS 的 `--qp-shadow-inset` 推出期望宽度，校验本目录的 7 张面板截图（旧图在允许名单内）；改窗口几何后这一步会点名需要重拍的图

A8 此前存在偶发崩溃（约四次一失败）：旧实现通过原生 `WKWebView.URL()` 读取页面地址，wry 在窗口尚未挂上 URL 时对该值 `unwrap()`，崩溃发生在主线程并终止整个进程。现改为让页面自己回报 `location.href` 并给每次探测加超时，连续五次运行均通过。

## 五、验收中修掉的缺陷

| 缺陷 | 表现 | 修复 |
| --- | --- | --- |
| 通知权限读取终止进程 | 无 app bundle 的裸二进制下调用 `UNUserNotificationCenter` 抛 `NSInternalInconsistencyException` 并 abort，所有加载面板的自检场景全红 | 先判断进程是否具备 app bundle（bundle 标识非空，或可执行文件位于 `<x>.app/Contents/MacOS/`），不具备时直接返回未知状态、不触碰该 API |
| 面板自检偶发崩溃 | 通过原生 `WKWebView.URL()` 读地址，wry 0.57 在窗口未挂 URL 时对该值 `unwrap()`，panic 发生在主线程并停掉事件循环（实测约四次一失败） | 改为页面自报 `location.href`，每次探测 400 ms 超时；连续五次运行全通过 |
| 额度卡片测试随日期失败 | fixture 把到期时间写死为固定日期，过期后文案从「最近过期」变为「过期时间」，回归门禁必然报红 | fixture 锚定到运行时刻 +3 天，断言用同一格式化逻辑生成 |
| 模型列表韧性测试随负载失败 | 用 250 ms 模拟卡顿配 200 ms 绝对耗时断言，高并发下事件循环阻塞即失败 | 改用挂起的 Promise 建模卡顿，断言预算在卡顿结束前返回 |
| 路由摘要测试随运行时刻失败 | 日窗口上界取 fixture 正午，记录时间却是真实 `now`，过午即落在窗口外 | 记录携带 fixture 时间戳 |
| 概览页出现两个用量分析入口 | 排行插槽组件自带一个「前往用量分析」，页面底部又渲染一个，同一屏出现两个相同入口 | 传入排行插槽时不再渲染页面级入口，并在测试中固定该行为 |

## 六、安全回归

| 检查项 | 结论 | 证据 |
| --- | --- | --- |
| 快捷面板 ACL 封闭 | 面板只拿到 8 条窄命令（面板生命周期、内容高度、托盘默认值、本地额度快照、三条通知命令），`shell_get_settings`/`set_settings`/更新器/测速/右键菜单一律拒绝 | `shell::quick_panel` 的 capability 单测；A6 的 `minimal-acl-blocks-main-commands` |
| 主窗口未扩权 | 主窗口 capability 不含任何 `allow-quick-panel` 前缀命令 | 同上 |
| 未授权访问 | `/api/quick-panel/*` 在未登录时返回 401，面板显示锁定态而非空数据 | A6 的 `signed-out-panel-reports-locked`、`quick-panel-routing-routes` |
| 账户脱敏 | 面板与通知文案不含账户名、凭据、请求/响应正文或原始错误；脱敏账户按「前几位 + 尾号」展示 | `quick-panel-routing-trace`（断言 `TOP_SECRET` 不入 trace）、`accountMask`、A11 的脱敏断言 |
| 导航限制 | 面板只允许同源页面，外部导航被拒绝 | A6 的 `external-navigation-rejected` |
| 登录失效清数据 | 会话失效时清空面板缓存与关注范围快照 | `quick-panel-cache`、`quick-panel-refresh-simulation` |
| 通知脱敏 | 通知文案取自固定表，不做字符串插值，因此没有拼接注入面 | `shell::notify` 的单测与 A11 |

## 七、数据口径核对

对照主窗口逐项核对（均有对应单测）：

- 双数据源（网关 / 本地会话）互斥，不做叠加；总 Token 恒等于输入与输出之和。
- 参考成本按用量发生日的汇率换算到全局显示币种，汇率缺失时保留原币并标注汇率日期；未知价与确认免费分开，未知不按 0 计。
- 渠道折扣只在两种成本都可用的记录上计算，同时给出可比较数与总数；参考成本为零时省略折扣。
- 额度阈值以 0%、10%、30% 为界；每项取最紧张的有效窗口；最低剩余额度取关注范围内已知百分比的最小值，未知不参与也不扩大范围。
- 日趋势固定 24 个本地小时桶，空缺与未来小时补零；其他周期按本地日聚合。
- 菜单栏指标与面板互不影响：菜单栏按自己的周期/数据源刷新，面板的临时筛选不写回设置。

## 八、已知限制

- Windows 与 Linux 未做实机验收，托盘菜单、通知投递与多显示器几何在这些平台仅有代码路径与单测覆盖。
- 全局快捷键的物理按键触发与真实冲突（第二个应用长期占用同一组合）未自动验证；冲突路径由注入式注册器驱动。
- 「最低剩余额度」依赖面板刷新时发布的关注范围快照，用户从不打开面板时菜单栏该项为空（未知），这是刻意的保守行为。
- 面板能力依赖外部认证服务与本地 Agent 登录态，离线或未登录时显示锁定/离线提示而非部分数据。
