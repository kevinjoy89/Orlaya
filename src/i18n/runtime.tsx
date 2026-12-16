import { DEFAULT_LOCALE, LOCALE_COOKIE, normalizeLocale } from "./config.js";

let translationMap = {};
let normalizedTranslationMap = {};
let currentLocale = DEFAULT_LOCALE;
let reloadCallbacks = [];

// 获取系统/浏览器探测语言（按优先级链依次判定：繁体 -> 简体 -> 英文）
/**
 * 探测系统或浏览器语言标记
 *
 * @return {string} 归一化后的语言代码（zh-TW / zh-CN / en）
 * @author wei
 * @since 2026-10-16
 */
export function resolveSystemLocale() {
  if (typeof navigator === "undefined") return DEFAULT_LOCALE;
  const nav = (navigator.language || DEFAULT_LOCALE).toLowerCase();
  if (nav.includes("tw") || nav.includes("hk") || nav.includes("hant"))
    return "zh-TW";
  if (nav.startsWith("zh")) return "zh-CN";
  return DEFAULT_LOCALE;
}

// Read locale from cookie
function getLocaleFromCookie() {
  if (typeof document === "undefined") return DEFAULT_LOCALE;
  const cookie = document.cookie
    .split(";")
    .find((c) => c.trim().startsWith(`${LOCALE_COOKIE}=`));
  const raw = cookie ? decodeURIComponent(cookie.split("=")[1] || "").trim() : "";
  return normalizeLocale(raw) || resolveSystemLocale();
}

// Dictionary keys and runtime text may carry different line breaks and indentation.
// Both sides are collapsed to single spaces so a JSX reflow cannot silently drop
// a translation
function normalizeTranslationKey(text) {
  return String(text).replace(/\s+/g, " ").trim();
}

function applyTranslationMap(map) {
  translationMap = map || {};
  normalizedTranslationMap = {};
  for (const key of Object.keys(translationMap)) {
    const normalized = normalizeTranslationKey(key);
    if (!normalizedTranslationMap[normalized]) {
      normalizedTranslationMap[normalized] = translationMap[key];
    }
  }
}

function lookupTranslation(text) {
  const direct = translationMap[text];
  if (direct) return direct;
  return normalizedTranslationMap[normalizeTranslationKey(text)];
}

// Load translation map
async function loadTranslations(locale) {
  if (locale === "en") {
    applyTranslationMap({});
    return;
  }
  
  try {
    const response = await fetch(`/i18n/literals/${locale}.json`);
    applyTranslationMap(await response.json());
  } catch (err) {
    console.error("Failed to load translations:", err);
    applyTranslationMap({});
  }
}

/**
 * 动态模式正则翻译器
 * 针对带动态参数、数量或类别拼接的英文文本进行中/繁匹配翻译
 * @param {string} text 待翻译的原始文本
 * @param {string} locale 当前语言代码
 * @return {string} 翻译后的文本，若无匹配则返回原文本
 */
// ==================== 动态文案模板表 ====================
//
// 设计:文案与匹配逻辑分离。translateDynamicPatterns 中的规则只负责
// 「正则匹配 + 提取参数」,译文统一收在本表,按语言查表渲染;
// 新增语言 = 在每条模板下补一行,规则代码零改动。
//
// 结构约定:
// - 简单模板:{ cn: "…{name}…", tw: "…{name}…" },占位符渲染时被参数替换
// - 词条映射(kinds):把捕获到的英文类别词翻成对应语言词,再作为参数进模板
//   或直接作为整段译文返回
// - 表项缺某语言时回退 cn(见 renderDynamic / pickLocalized)
const DYNAMIC_TEMPLATES = {
  showing: { cn: "显示 {a}-{b} / 共 {c} 条", tw: "顯示 {a}-{b} / 共 {c} 條" },
  perPage: { cn: "{n} 条 / 页", tw: "{n} 條 / 頁" },
  perPageSuffix: { cn: "/ 页", tw: "/ 頁" },
  page: { cn: "第 {a} / {b} 页", tw: "第 {a} / {b} 頁" },
  quota: { cn: "{n} 个配额", tw: "{n} 個配額" },
  connCount: { cn: "{n} 个连接", tw: "{n} 個連線" },
  usingStoredKeys: { cn: "使用已保存的密钥 · {n} 个连接", tw: "使用已儲存的金鑰 · {n} 個連線" },
  resetCredit: { cn: "{n} 次重置额度", tw: "{n} 次重設額度" },
  available: { cn: "{n} 个可用", tw: "{n} 個可用" },
  showAllProviders: { cn: "显示全部 {n} 个供应商", tw: "顯示全部 {n} 個供应商" },
  agentToolCount: { cn: "{n} 个工具", tw: "{n} 個工具" },
  agentModelCount: { cn: "{n} 个模型", tw: "{n} 個模型" },
  mappedModelsCount: { cn: "{a} / {b} 已映射", tw: "{a} / {b} 已映射" },
  advancedEnabledCount: { cn: "{n} 项已启用", tw: "{n} 項已啟用" },
  addKey: { cn: "添加 {name} API 密钥", tw: "新增 {name} API 金鑰" },
  addCookie: { cn: "添加 {name} Cookie 值", tw: "新增 {name} Cookie 值" },
  addPat: { cn: "添加 {name} 个人访问令牌 (PAT)", tw: "新增 {name} 個人存取權杖 (PAT)" },
  applyProxy: { cn: "应用代理（{n} 个连接）", tw: "套用代理（{n} 個連線）" },
  deleteConns: { cn: "删除 {n} 个连接", tw: "刪除 {n} 個連線" },
  deleteConnsMsg: { cn: "删除这 {n} 个连接？此操作无法撤销。", tw: "刪除這 {n} 個連線？此操作無法復原。" },
  kiroVia: { cn: "通过 {name} 连接 Kiro", tw: "透過 {name} 連線 Kiro" },
  connectProvider: { cn: "连接 {name}", tw: "連接 {name}" },
  accountConnected: { cn: "您的 {name} 账号已成功连接。", tw: "您的 {name} 帳號已成功連線。" },
  autoPingSubtitle: { cn: "为 {name} 自动探测配额", tw: "為 {name} 自動探測配額" },
  maxOutputShort: { cn: "输出 {n}", tw: "輸出 {n}" },
  relativeMinutesAgo: { cn: "{n} 分钟前", tw: "{n} 分鐘前" },
  relativeHoursAgo: { cn: "{n} 小时前", tw: "{n} 小時前" },
  relativeDaysAgo: { cn: "{n} 天前", tw: "{n} 天前" },
  providerHealth: { cn: "健康度 {n}%", tw: "健康度 {n}%" },
  allStatuses: { cn: "所有状态", tw: "所有狀態" },
  editCompat: { cn: "编辑 {kind} 兼容节点", tw: "編輯 {kind} 相容節點" },
  rotatePools: { cn: "按顺序在全部 {n} 个活跃代理池间轮换。状态保存在内存中（重启后重置）。", tw: "按順序在全部 {n} 個活躍代理池間輪換。狀態儲存在記憶體中（重啟後重設）。" },
  randomPool: { cn: "每次请求从 {n} 个活跃代理池中随机选择一个。", tw: "每次請求從 {n} 個活躍代理池中隨機選取一個。" },
  connStatConnected: { cn: "{n} 个已连接", tw: "{n} 個已連線" },
  connStatError: { cn: "{n} 个错误", tw: "{n} 個錯誤" },
  connStatAdded: { cn: "{n} 个已添加", tw: "{n} 個已新增" },
  apiKeysCount: { cn: "{n} 个 API Key", tw: "{n} 個 API 金鑰" },
  keysStatus: { cn: "{a} 个启用 · {b} 个暂停", tw: "{a} 個啟用 · {b} 個暫停" },
  nodesSummary: { cn: "{a} 个节点 · {b} 健康 · {c} 异常 · {d} 未测试", tw: "{a} 個節點 · {b} 健康 · {c} 異常 · {d} 未測試" },
  errorUntested: { cn: "异常 {a} · 未测试 {b}", tw: "異常 {a} · 未測試 {b}" },
  connsInError: { cn: "{n} 个连接异常", tw: "{n} 個連線異常" },
  customModelsCount: { cn: "{n} 个自定义模型", tw: "{n} 個自訂模型" },
  modelsDisabled: { cn: "{n} 个模型已停用", tw: "{n} 個模型已停用" },
  applyProxyCount: { cn: "为 {n} 个连接批量应用代理", tw: "為 {n} 個連線批次套用代理" },
  rotateAcrossPools: { cn: "在 {n} 个活跃代理池间轮换", tw: "在 {n} 個活躍代理池間輪換" },
  applyToConn: { cn: "应用到 {n} 个连接", tw: "套用到 {n} 個連線" },
  maxPerDay: { cn: "每天最多 {n} 次", tw: "每天最多 {n} 次" },
  passthroughAlias: { cn: "原样透传给 {a}", tw: "原樣透傳給 {a}" },
  provModelCount: { cn: "{a} 个供应商 · {b} 个模型", tw: "{a} 個供應商 · {b} 個模型" },
  comboSummary: { cn: "（{a} 个供应商 · {b} 个组合）", tw: "（{a} 個供應商 · {b} 個組合）" },
  addModel: { cn: "添加 {kind} 模型", tw: "新增 {kind} 模型" },
  addModelCombo: { cn: "添加 {kind} 模型到组合", tw: "新增 {kind} 模型至組合" },
  addModelNoKind: { cn: "添加模型", tw: "新增模型" },
  addModelComboNoKind: { cn: "添加模型到组合", tw: "新增模型至組合" },
  allowedFor: { cn: "已为 \"{name}\" 允许", tw: "已為 \"{name}\" 允許" },
  restrictKeyConfirm: { cn: "限制 API 密钥 \"{name}\"？该密钥将只能调用您添加的组合和模型。在您添加之前，它无法调用任何内容。", tw: "限制 API 金鑰 \"{name}\"？該金鑰將只能呼叫您新增的組合和模型。在您新增之前，它無法呼叫任何內容。" },
  selectAll: { cn: "全选 ({n})", tw: "全選 ({n})" },
  selectedCount: { cn: "已选择 {n} 项", tw: "已選取 {n} 項" },
  ctxMax: { cn: "上下文 {ctx} · 最大 {max}", tw: "上下文 {ctx} · 最大 {max}" },
  ctx: { cn: "上下文 {ctx}", tw: "上下文 {ctx}" },
  maxOut: { cn: "最大 {n}", tw: "最大 {n}" },
  plusMore: { cn: "+{n} 更多", tw: "+{n} 更多" },
  noModelsPool: { cn: "池中暂无模型（将回退到 {model}）", tw: "池中暫無模型（將回退到 {model}）" },
  autoJudge: { cn: "自动 — {model}", tw: "自動 — {model}" },
  countdownDay: { cn: "{n}天", tw: "{n}天" },
  countdownHour: { cn: "{n}小时", tw: "{n}小時" },
  countdownMinute: { cn: "{n}分钟", tw: "{n}分鐘" },
  countdownSecond: { cn: "{n}秒", tw: "{n}秒" },
  countdownExpires: { cn: "{time}后到期", tw: "{time}後到期" },
  countdownIn: { cn: "{time}后", tw: "{time}後" },
  bonusPack: { cn: "福利包 {n}", tw: "福利包 {n}" },
  checkingTool: { cn: "正在检查 {name}...", tw: "正在檢查 {name}..." },
  notDetected: { cn: "本地未检测到 {name}", tw: "本機未偵測到 {name}" },
  toolConfig: { cn: "{name} 配置", tw: "{name} 設定" },
  configPath: { cn: "配置路径：{path}", tw: "設定路徑：{path}" },
  manageProvidersTitle: { cn: "管理您的 {kind} 供应商", tw: "管理您的 {kind} 供應商" },
  vision: { cn: "视觉 — 图像 ({formats})", tw: "視覺 — 影像 ({formats})" },
  audio: { cn: "音频 — 音频输入", tw: "音訊 — 音訊輸入" },
  allTestsPassed: { cn: "全部 {n} 项测试通过", tw: "全部 {n} 項測試通過" },
  passedFailed: { cn: "{a}/{b} 项通过，{f} 项失败", tw: "{a}/{b} 項通過，{f} 項失敗" },
  cooldownCleared: { cn: "已清除 {name} 的冷却", tw: "已清除 {name} 的冷卻" },
  deletedConnsFailed: { cn: "已删除 {a} 个连接，{f} 个失败。", tw: "已刪除 {a} 個連線，{f} 個失敗。" },
  deletedFailures: { cn: "删除完成，其中 {n} 个失败。", tw: "刪除完成，其中 {n} 個失敗。" },
  addedModels: { cn: "成功添加 {n} 个模型", tw: "成功新增 {n} 個模型" },
  cannotDeletePool: { cn: "无法删除：仍有 {n} 个连接正在使用此代理池。", tw: "無法刪除：仍有 {n} 個連線正在使用此代理池。" },
  healthCheckDone: { cn: "健康检查完成。存活: {alive}，失效: {dead}", tw: "健康檢查完成。存活: {alive}，失效: {dead}" },
  disabledDeadProxies: { cn: "已禁用 {n} 个失效代理", tw: "已停用 {n} 個無效代理" },
  batchImport: { cn: "批量导入完成：创建 {c}，跳过 {s}，失败 {f}", tw: "批次匯入完成：建立 {c}，略過 {s}，失敗 {f}" },
  deleteCombo: { cn: "删除组合 \"{name}\"？", tw: "刪除組合 \"{name}\"？" },
  noModelsToGen: { cn: "没有可用于生成的 {kind} 模型。", tw: "沒有可用於產生的 {kind} 模型。" },
  allCombosExist: { cn: "全部 {n} 个 {kind} 组合已存在。无需创建。", tw: "全部 {n} 個 {kind} 組合已存在。無需建立。" },
  failedToGen: { cn: "生成 {name} 失败", tw: "產生 {name} 失敗" },
  failedToPreview: { cn: "预览 {name} 失败", tw: "預覽 {name} 失敗" },
  invalidHeader: { cn: "无效的请求头名称：{name}", tw: "無效的請求頭名稱：{name}" },
  headerNoOverride: { cn: "请求头 {name} 无法被覆盖", tw: "請求頭 {name} 無法被覆寫" },
  dupHeader: { cn: "重复的请求头名称：{name}", tw: "重複的請求頭名稱：{name}" },
  updatedFailedReqs: { cn: "更新完成，其中 {n} 个请求失败。", tw: "更新完成，其中 {n} 個請求失敗。" },
  comboWord: { cn: "组合", tw: "組合" },
  customPrefix: { cn: "自定义 · {name}", tw: "自訂 · {name}" },
  modelsKind: { cn: "模型 — {kind}", tw: "模型 — {kind}" },
  grounding: { cn: "免费 —— 通过 Antigravity OAuth 账户使用 Google Search Grounding。", tw: "免費 —— 透過 Antigravity OAuth 帳戶使用 Google Search Grounding。" },
  freeTier: { cn: "免费层：通过 AI Studio 使用 {provider} 每分钟 {n} 次请求，每天 {tokens} Token。", tw: "免費層：透過 AI Studio 使用 {provider} 每分鐘 {n} 次請求，每天 {tokens} Token。" },
  uninstallExtra: { cn: "卸载 [{name}]", tw: "解除安裝 [{name}]" },
  removeExtra: { cn: "移除 [{name}]", tw: "移除 [{name}]" },
  removeExtraPkg: { cn: "移除 [{name}] 及其相关依赖包？", tw: "移除 [{name}] 及其相關相依套件？" },
  installExtra: { cn: "安装 [{name}]", tw: "安裝 [{name}]" },
  compressAst: { cn: "可启用 AST 代码压缩 (Python/JS/TS/Go/Rust/Java/C/C++/Perl)。添加 ", tw: "可啟用 AST 程式碼壓縮 (Python/JS/TS/Go/Rust/Java/C/C++/Perl)。新增 " },
  compressKompress: { cn: "可启用针对散文/智能体轨迹的 Kompress-v2 HF 模型（需额外下载约 1 GB 依赖：torch + huggingface-hub）。", tw: "可啟用針對散文/代理軌跡的 Kompress-v2 HF 模型（需額外下載約 1 GB 相依套件：torch + huggingface-hub）。" },
  compressFull: { cn: "安装仅下载依赖包；使用 on/off 激活它（将重启代理）。默认安装仅包含 [proxy]（仅针对 JSON 的 SmartCrusher）。添加 [code] 可启用 AST 代码压缩 (Python/JS/TS/Go/Rust/Java/C/C++/Perl)。添加 [ml] 可启用针对散文/智能体执行轨迹的 Kompress-v2 HF 模型（需额外下载约 1 GB 依赖：torch + huggingface-hub）。", tw: "安裝僅下載相依套件；使用 on/off 啟用它（將重啟代理）。預設安裝僅包含 [proxy]（僅針對 JSON 的 SmartCrusher）。新增 [code] 可啟用 AST 程式碼壓縮 (Python/JS/TS/Go/Rust/Java/C/C++/Perl)。新增 [ml] 可啟用針對散文/代理軌跡的 Kompress-v2 HF 模型（需額外下載約 1 GB 相依套件：torch + huggingface-hub）。" },
  modelsTracked: { cn: "已收录 {n} 个模型", tw: "已收錄 {n} 個模型" },
  syncModels: { cn: "已从 models.dev 同步 {n} 个模型", tw: "已從 models.dev 同步 {n} 個模型" },
  updatedDate: { cn: "已更新 {date}", tw: "已更新 {date}" },
  providerUsageError: { cn: "{who} 用量 API 错误（{code}）{tail}", tw: "{who} 用量 API 錯誤（{code}）{tail}" },
  providerCtxError: { cn: "{who} 错误：{detail}", tw: "{who} 錯誤：{detail}" },
  unableToFetchUsage: { cn: "{who} 已连接。无法获取用量：{detail}", tw: "{who} 已連線。無法取得用量：{detail}" },
  usageTempUnavailable: { cn: "{who} 已连接。用量 API 暂时不可用（{code}）。", tw: "{who} 已連線。用量 API 暫時無法使用（{code}）。" },
  credentialNotAvailable: { cn: "{who}（{id}）凭据不可用。", tw: "{who}（{id}）憑證不可用。" },
  usageFetchReturned: { cn: "{who} 已连接。用量获取返回 {code}。", tw: "{who} 已連線。用量取得回應 {code}。" },
  quotaApiError: { cn: "{who} 配额错误：{detail}", tw: "{who} 配額錯誤：{detail}" },
  apiErrorWithStatus: { cn: "API 错误 {code}：{detail}", tw: "API 錯誤 {code}：{detail}" },
  quotaFetchFailed: { cn: "获取配额失败", tw: "取得配額失敗" },
  usageEndpointError: { cn: "{who} 用量接口错误（{code}）。", tw: "{who} 用量端點錯誤（{code}）。" },
  sessionHours: { cn: "会话（{n} 小时）", tw: "工作階段（{n} 小時）" },
  limitNumber: { cn: "限额（{n}）", tw: "限額（{n}）" },
  modelsCount: { cn: "{n} 个模型", tw: "{n} 個模型" },
  deselectAll: { cn: "取消全选 ({n})", tw: "取消全選 ({n})" },
  wildcardRemove: { cn: "点击移除通配 {value}", tw: "點擊移除萬用 {value}" },
  wildcardAllow: { cn: "点击允许 {name} 的全部模型（{value}）", tw: "點擊允許 {name} 的全部模型（{value}）" },
  autoPrefixed: { cn: "自动加前缀 \"{value}\"。", tw: "自動加前綴 \"{value}\"。" },
  securityRequiredPrefix: { cn: "安全要求：", tw: "安全要求：" },
  removeEntry: { cn: "移除 {name}", tw: "移除 {name}" },
  pauseKeyConfirm: { cn: "暂停 API 密钥 \"{name}\"？该密钥将立即停止工作，但之后可以恢复。", tw: "暫停 API 金鑰 \"{name}\"？該金鑰將立即停止工作，但之後可以恢復。" },
  syncedOtherBrowserAccount: {
    cn: "浏览器中未找到当前账号的活跃会话，已改为同步「{name}」（当前卡片未被覆盖）。请在浏览器登录原账号后重试。",
    tw: "瀏覽器中未找到目前帳號的活躍工作階段，已改為同步「{name}」（目前卡片未被覆寫）。請在瀏覽器登入原帳號後重試。",
  },
  // ── 词条映射:英文类别词 → 各语言译文 ──
  // 10. 媒体类型配置卡片标题(窄表:命中才翻译,否则落到后面的宽表)
  mediaConfigTitleKinds: {
    "Text To Speech": { cn: "文本转语音配置", tw: "文字轉語音設定" },
    "Speech To Text": { cn: "语音转文本配置", tw: "語音轉文字設定" },
    "Text to Image": { cn: "文本转图像配置", tw: "文字轉影像設定" },
    "Image to Text": { cn: "图像转文本配置", tw: "影像轉文字設定" },
    "Embedding": { cn: "嵌入配置", tw: "嵌入設定" },
    "Web Search": { cn: "Web 搜索配置", tw: "Web 搜尋設定" },
    "Web Fetch": { cn: "Web 抓取配置", tw: "Web 擷取設定" },
    "Video": { cn: "视频配置", tw: "影片設定" },
    "Music": { cn: "音乐配置", tw: "音樂設定" },
  },
  // 21.2 供应商配置卡片标题(宽表:未命中回退原文)
  kindConfigKinds: {
    "System One": { cn: "System One", tw: "System One" },
    "Web Search": { cn: "Web 搜索", tw: "Web 搜尋" },
    "Web Fetch": { cn: "Web 抓取", tw: "Web 擷取" },
    "Embedding": { cn: "嵌入", tw: "嵌入" },
    "Speech To Text": { cn: "语音转文本", tw: "語音轉文字" },
    "Text To Speech": { cn: "文本转语音", tw: "文字轉語音" },
    "Text to Image": { cn: "文本转图像", tw: "文字轉影像" },
    "Image to Text": { cn: "图像转文本", tw: "影像轉文字" },
    "Image": { cn: "图像", tw: "影像" },
    "Video": { cn: "视频", tw: "影片" },
    "Music": { cn: "音乐", tw: "音樂" },
  },
  // 22. 媒体供应商头部页面描述(未命中回退原文)
  manageProvidersKinds: {
    "Text To Speech": { cn: "文本转语音", tw: "文字轉語音" },
    "Speech To Text": { cn: "语音转文本", tw: "語音轉文字" },
    "Text to Image": { cn: "文本转图像", tw: "文字轉影像" },
    "Image to Text": { cn: "图像转文本", tw: "影像轉文字" },
    "Embedding": { cn: "嵌入", tw: "嵌入" },
    "Web Search": { cn: "Web 搜索", tw: "Web 搜尋" },
    "Web Fetch": { cn: "Web 抓取", tw: "Web 擷取" },
    "Video": { cn: "视频", tw: "影片" },
    "Music": { cn: "音乐", tw: "音樂" },
    "System One": { cn: "System One", tw: "System One" },
    "Web Fetch & Search": { cn: "Web 抓取与搜索", tw: "Web 擷取與搜尋" },
    "web": { cn: "Web", tw: "Web" },
    "AI provider": { cn: "AI 供应商", tw: "AI 供应商" },
  },
  // 30/32. 服务类型全大写标签(models.dev 卡片等)
  upperKindKinds: {
    "WEBSEARCH": { cn: "网页搜索", tw: "網頁搜尋" },
    "WEBFETCH": { cn: "网页抓取", tw: "網頁抓取" },
    "EMBEDDING": { cn: "嵌入", tw: "嵌入" },
    "TTS": { cn: "文本转语音", tw: "文字轉語音" },
    "STT": { cn: "语音转文本", tw: "語音轉文字" },
    "SYSTEMONE": { cn: "System One", tw: "System One" },
    "IMAGETOTEXT": { cn: "图像转文本", tw: "影像轉文字" },
    "IMAGE": { cn: "图像", tw: "影像" },
    "VIDEO": { cn: "视频", tw: "影片" },
    "MUSIC": { cn: "音乐", tw: "音樂" },
  },
  // 34. 配额周期名称
  quotaPeriodKinds: {
    "rolling": { cn: "滚动配额", tw: "滾動配額" },
    "weekly": { cn: "周度配额", tw: "週度配額" },
    "monthly": { cn: "月度配额", tw: "月度配額" },
    "daily": { cn: "每日配额", tw: "每日配額" },
    "session": { cn: "会话配额", tw: "工作階段配額" },
  },

  // ── Providers module coverage: connection rows, compat nodes, model management,
  // example cards. Each id is exercised by tests/unit/providers-module-i18n.test.ts.
  connStatErrorCode: { cn: "{n} 个错误（{code}）", tw: "{n} 個錯誤（{code}）" },
  connPool: { cn: "代理池：{name}", tw: "代理池：{name}" },
  connPoolMissing: { cn: "代理池：{name}（未激活/缺失）", tw: "代理池：{name}（未啟用/缺失）" },
  connLegacy: { cn: "旧版：{url}", tw: "舊版：{url}" },
  autoPingScheduled: { cn: "按计划（{summary}）", tw: "按排程（{summary}）" },
  autoPingActive: { cn: "自动探测已开启：{modes}。点击进行配置。", tw: "自動探測已開啟：{modes}。點擊進行設定。" },
  compatBaseUrlHint: { cn: "为兼容 {kind} 的 API 使用基础 URL（以 /v1 结尾）", tw: "為相容 {kind} 的 API 使用基礎 URL（以 /v1 結尾）" },
  failedWithDetail: { cn: "失败：{detail}", tw: "失敗：{detail}" },
  disableAllModels: { cn: "禁用全部 {n} 个模型？", tw: "停用全部 {n} 個模型？" },
  deleteCompatNode: { cn: "删除此 {kind} 兼容节点？", tw: "刪除此 {kind} 相容節點？" },
  requestFailedStatus: { cn: "请求失败：{code}", tw: "請求失敗：{code}" },
  ctxTooltip: { cn: "{name} · 上下文 {n}k", tw: "{name} · 上下文 {n}k" },
  thinkingLevel: { cn: "思考：{level}", tw: "思考：{level}" },
  quotaPingFor: { cn: "为 {name} 配置自动化配额探测任务 — 选择一种模式", tw: "為 {name} 設定自動化配額探測任務 — 選擇一種模式" },
  modelsKindSuffix: { cn: " — {kind}", tw: " — {kind}" },
  // 35. 本地会话三口径卡的请求数与口径说明
  agentDirectSub: { cn: "{n} 个请求 · 本地日志", tw: "{n} 個請求 · 本地日誌" },
  agentViaSub: { cn: "{n} 个请求 · 网关统计", tw: "{n} 個請求 · 閘道統計" },
  agentTotalSub: { cn: "{n} 个请求 · {cost}", tw: "{n} 個請求 · {cost}" },
  // 缓存率卡片的悬停提示：命中数 / 输入侧总数
  agentCacheTip: { cn: "{hit} 命中 / {total} 输入 Token", tw: "{hit} 命中 / {total} 輸入 Token" },
  // 51. Generic: error prefix / relative time / account suffix / monthly quota
  errCode: { cn: "错误：{code}", tw: "錯誤：{code}" },
  timeAgoM: { cn: "{n} 分钟前", tw: "{n} 分鐘前" },
  timeAgoH: { cn: "{n} 小时前", tw: "{n} 小時前" },
  timeAgoD: { cn: "{n} 天前", tw: "{n} 天前" },
  accountIdShort: { cn: "账户 {id}...", tw: "帳戶 {id}..." },
  perMonth: { cn: "{n} / 月", tw: "{n} / 月" },
  // 52. Quota reset credit chain (Claude/Codex)
  resetsLeft: { cn: "剩 {n} 次重置", tw: "剩 {n} 次重設" },
  weeklyResetDay: { cn: "每周重置日：{date}", tw: "每週重設日：{date}" },
  useResetNow: { cn: "现在使用重置（剩 {n} 次，{date} 前有效） · 重填 {limits} 限额", tw: "現在使用重設（剩 {n} 次，{date} 前有效） · 重填 {limits} 限額" },
  useOneResetAvail: { cn: "使用 1 次 {label}。可用：{n}", tw: "使用 1 次 {label}。可用：{n}" },
  useOneResetAvailTail: { cn: "使用 1 次 {label}。可用 {n} 次。", tw: "使用 1 次 {label}。可用 {n} 次。" },
  noResetAvail: { cn: "没有可用的 {label}", tw: "沒有可用的 {label}" },
  refillsConfirm: { cn: "立即为 {label} 重填 {limits} · 每周重置日仍为 {date}。此操作无法撤销。剩余重置次数：{n}。", tw: "立即為 {label} 重填 {limits} · 每週重設日仍為 {date}。此操作無法復原。剩餘重設次數：{n}。" },
  useOneForConfirm: { cn: "为 {label} 使用 1 次 {credit}。此操作无法撤销。剩余额度：{n}。", tw: "為 {label} 使用 1 次 {credit}。此操作無法復原。剩餘額度：{n}。" },
  noAccountsFor: { cn: "{provider} 下没有{status}账户。", tw: "{provider} 下沒有{status}帳戶。" },
  bareCountdownDH: { cn: "{d}天 {h}小时", tw: "{d}天 {h}小時" },
  bareCountdownH: { cn: "{n}小时", tw: "{n}小時" },
  // 53. Quota table
  usedUnlimited: { cn: "已用 {n} · 不限量", tw: "已用 {n} · 不限量" },
  balanceCurrency: { cn: "余额：{amount} {currency}", tw: "餘額：{amount} {currency}" },
  balancePlain: { cn: "余额：{amount}", tw: "餘額：{amount}" },
  openUsageUrl: { cn: "打开用量详情：{url}", tw: "打開用量詳情：{url}" },
  openUsageFor: { cn: "打开 {name} 的用量详情", tw: "打開 {name} 的用量詳情" },
  // 54. Proxy pool bulk actions
  deletePoolConfirm: { cn: "删除代理池 “{name}”？", tw: "刪除代理池 “{name}”？" },
  deleteProxyPools: { cn: "删除 {n} 个代理池？", tw: "刪除 {n} 個代理池？" },
  activatedOk: { cn: "已激活 {n} 个", tw: "已啟用 {n} 個" },
  activatedFail: { cn: "已激活 {n} 个，失败 {f} 个", tw: "已啟用 {n} 個，{f} 個失敗" },
  deactivatedOk: { cn: "已停用 {n} 个", tw: "已停用 {n} 個" },
  deactivatedFail: { cn: "已停用 {n} 个，失败 {f} 个", tw: "已停用 {n} 個，{f} 個失敗" },
  deletedPoolsOk: { cn: "已删除 {n} 个", tw: "已刪除 {n} 個" },
  deletedPoolsBound: { cn: "已删除 {n} 个，{b} 个仍绑定连接", tw: "已刪除 {n} 個，{b} 個仍綁定連線" },
  deletedPoolsBoundFailed: { cn: "已删除 {n} 个，{b} 个仍绑定连接，{f} 个失败", tw: "已刪除 {n} 個，{b} 個仍綁定連線，{f} 個失敗" },
  deletedPoolsFailed: { cn: "已删除 {n} 个，{f} 个失败", tw: "已刪除 {n} 個，{f} 個失敗" },
  deadProxyConfirm: { cn: "存活 {alive} 个，失效 {dead} 个。\n\n禁用这 {dead} 个失效代理？", tw: "存活 {alive} 個，失效 {dead} 個。\n\n停用這 {dead} 個失效代理？" },
  invalidProxyPrefix: { cn: "无效的代理格式：", tw: "無效的代理格式：" },
  importLineError: { cn: "第 {n} 行：{msg}", tw: "第 {n} 行：{msg}" },
  checkingProgress: { cn: "检查中 {a}/{b}", tw: "檢查中 {a}/{b}" },
  // 55. Agent quick-setup tool cards
  selectModelFor: { cn: "为 {name} 选择模型", tw: "為 {name} 選擇模型" },
  restartToApply: { cn: "重启 {name} 以应用更改", tw: "重新啟動 {name} 以套用變更" },
  comboCreatedAdded: { cn: "组合 “{name}” 已创建并添加。", tw: "組合 “{name}” 已建立並新增。" },
  selectLabelModel: { cn: "选择 {label} 模型", tw: "選擇 {label} 模型" },
  inheritPlaceholder: { cn: "{model}（继承主模型）", tw: "{model}（繼承主模型）" },
  defaultInherit: { cn: "默认（{model}）", tw: "預設（{model}）" },
  ctxSuffixK: { cn: "· 上下文 {n}K", tw: "· 上下文 {n}K" },
  installedCount: { cn: "{n} 个已安装", tw: "{n} 個已安裝" },
  defaultProfileTitle: { cn: "默认配置 — {status}", tw: "預設設定檔 — {status}" },
  namedProfileStatus: { cn: "{name} — {status}", tw: "{name} — {status}" },
  settingsAppliedProfile: { cn: "设置已应用到 {label}！", tw: "設定已套用到 {label}！" },
  settingsResetProfile: { cn: "已重置 {label} 的设置！", tw: "已重設 {label} 的設定！" },
  notOrlayaEndpoint: { cn: "“{url}” 不是 Orlaya 端点。请先选择本地端点、云端端点或已保存的 Orlaya 端点，再应用到所有配置。", tw: "「{url}」不是 Orlaya 端點。請先選擇本機端點、雲端端點或已儲存的 Orlaya 端點，再套用到所有設定檔。" },
  endpointAppliedProfiles: { cn: "端点与 API 密钥已应用到 {n} 个配置。", tw: "端點與 API 金鑰已套用到 {n} 個設定檔。" },
  updatedSkippedProfiles: { cn: "已更新 {n} 个配置，跳过 {m} 个：{detail}", tw: "已更新 {n} 個設定檔，跳過 {m} 個：{detail}" },
  hermesRoleTitle: { cn: "为 Hermes Agent 选择模型 — {role}", tw: "為 Hermes Agent 選擇模型 — {role}" },
  profileName: { cn: "配置 “{name}”", tw: "設定檔「{name}」" },
  // 56. Model combos
  generateFor: { cn: "生成 {name}", tw: "產生 {name}" },
  createCombosConfirm: { cn: "创建 {n} 个以 {source} 模型 ID 命名的组合（预置 cu/… 或 cc/… 路由）。{s} 个已存在，将被跳过。之后可编辑任意组合添加故障转移。", tw: "建立 {n} 個以 {source} 模型 ID 命名的組合（預置 cu/… 或 cc/… 路由）。{s} 個已存在，將被略過。之後可編輯任意組合新增故障轉移。" },
  deleteSelectedCombos: { cn: "删除 {n} 个选中的组合？此操作无法撤销。", tw: "刪除 {n} 個選取的組合？此操作無法復原。" },
  enableAdapter: { cn: "启用 {name} 适配器", tw: "啟用 {name} 適配器" },
  roundRobinAdapter: { cn: "轮询 {name} 适配器", tw: "輪詢 {name} 適配器" },
  selectName: { cn: "选择 {name}", tw: "選取 {name}" },
  selectCombo: { cn: "选择组合 {name}", tw: "選取組合 {name}" },
  // 57. OAuth modal
  ideNotDetected: { cn: "未检测到 {name} IDE。", tw: "未偵測到 {name} IDE。" },
  installIdeToken: { cn: "安装 {name} IDE 以获取令牌，或使用“使用浏览器登录”。", tw: "安裝 {name} IDE 以取得權杖，或使用「使用瀏覽器登入」。" },
  failedCallbackServer: { cn: "启动 {name} 回调服务失败", tw: "啟動 {name} 回呼服務失敗" },
  // 58. Auto-detect schedule
  dailySlots: { cn: "每日时段（{tz}）", tw: "每日時段（{tz}）" },
  coversUntil: { cn: "覆盖 {a} – {b}，然后暂停到次日 {c}。", tw: "覆蓋 {a} – {b}，然後暫停到次日 {c}。" },
  // 59. Usage auto-refresh and tool/model combo counts
  autoRefreshInterval: { cn: "{n} 秒自动刷新", tw: "{n} 秒自動重新整理" },
  toolsModelsTitle: { cn: "{a} 个工具 · {b} 个模型", tw: "{a} 個工具 · {b} 個模型" },
  // 60. Speedtest
  speedtestFailed: { cn: "测速请求失败 ({status}): {detail}", tw: "測速請求失敗 ({status}): {detail}" },
  protocolsSupported: { cn: "支持 {n} 种协议", tw: "支援 {n} 種協定" },
  benchmarkModelTitle: { cn: "{name} · 参测模型", tw: "{name} · 參測模型" },
  fileSavedTo: { cn: "文件已保存至：{path}", tw: "檔案已儲存至：{path}" },
  exportedAs: { cn: "评测历史记录已导出为 {name}", tw: "評測歷史記錄已匯出為 {name}" },
  exportFailedMsg: { cn: "导出失败：{detail}", tw: "匯出失敗：{detail}" },
  egUrl: { cn: "例如 {url}", tw: "例如 {url}" },
  benchmarkErrorLabel: { cn: "评测失败：{name}", tw: "評測失敗：{name}" },
  settingUpAuth: { cn: "正在设置 {name} 认证", tw: "正在設定 {name} 認證" },
  // 61. Provider compatible models
  chooseOr: { cn: "选择 {a} 或 {b}。", tw: "選擇 {a} 或 {b}。" },
  addCompatManually: { cn: "手动添加 {kind} 兼容模型，或从 /models 端点导入。", tw: "手動新增 {kind} 相容模型，或從 /models 端點匯入。" },
  // 62. Check-in and HTTP errors
  alreadyCheckedIn: { cn: "今日已签到", tw: "今日已簽到" },
  httpErrorWithDetail: { cn: "HTTP {code}：{detail}", tw: "HTTP {code}：{detail}" },
  checkinFailedDetail: { cn: "签到失败：{detail}", tw: "簽到失敗：{detail}" },
  providerCheckinError: { cn: "{who} 签到 API 错误（{code}）{tail}", tw: "{who} 簽到 API 錯誤（{code}）{tail}" },
  providerCheckinStatusError: { cn: "{who} 签到状态 API 错误（{code}）{tail}", tw: "{who} 簽到狀態 API 錯誤（{code}）{tail}" },
  providerCheckinCtxError: { cn: "{who} 签到错误：{detail}", tw: "{who} 簽到錯誤：{detail}" },
  providerCheckinStatusCtxError: { cn: "{who} 签到状态错误：{detail}", tw: "{who} 簽到狀態錯誤：{detail}" },
  providerBalanceCtxError: { cn: "{who} 余额错误：{detail}", tw: "{who} 餘額錯誤：{detail}" },
  // 63. Model card badges and model test status errors
  maxOutputTag: { cn: "输出 {n}", tw: "輸出 {n}" },
  maxOutputTooltip: { cn: "最大输出 {n} tokens", tw: "最大輸出 {n} tokens" },
  contextWindowTooltip: { cn: "上下文窗口 {n} tokens", tw: "上下文視窗 {n} tokens" },
  providerStatusError: { cn: "供应商状态 {status}：{detail}", tw: "供應商狀態 {status}：{detail}" },
  noActiveCredentialsFor: { cn: "该供应商没有可用凭据：{provider}", tw: "該供應商沒有可用憑據：{provider}" },
};

// 按语言渲染模板:缺失占位符原样保留,模板缺失返回 null 交由调用方兜底
function renderDynamic(id, params, lang) {
  const tpl = DYNAMIC_TEMPLATES[id];
  const template = tpl?.[lang] ?? tpl?.cn;
  if (typeof template !== "string") return null;
  return template.replace(/\{(\w+)\}/g, (raw, key) =>
    params[key] !== undefined ? String(params[key]) : raw,
  );
}

// 查词条映射:命中返回对应语言译文,未命中返回 null
function pickLocalized(map, key, lang) {
  const entry = map?.[key];
  if (!entry) return null;
  return entry[lang] ?? entry.cn ?? null;
}

export function translateDynamicPatterns(text, locale) {
  if (locale !== "zh-CN" && locale !== "zh-TW") return text;
  const lang = locale === "zh-TW" ? "tw" : "cn";
  const antigravityQuota = text.match(/^(Gemini|Claude\/GPT) · (Five Hour|Weekly) Limit Remaining$/);
  if (antigravityQuota) {
    const window = antigravityQuota[2] === "Five Hour" ? "5 小时" : "每周";
    const localizedWindow = lang === "tw" ? window.replace("小时", "小時").replace("每周", "每週") : window;
    return `${antigravityQuota[1]} · ${localizedWindow}${lang === "tw" ? "剩餘配額" : "剩余配额"}`;
  }


  // 1. 分页 "Showing 1-20 of 35" / "Showing 1 to 20 of 35 results"
  let m = text.match(/^Showing\s+(\d+)(?:\s*-\s*|\s+to\s+)(\d+)\s+of\s+(\d+)(?:\s+results)?$/i);
  if (m) return renderDynamic("showing", { a: m[1], b: m[2], c: m[3] }, lang) ?? text;

  // 2. 每页条数 "20 / page" 及独立后缀 "/ page"
  m = text.match(/^(\d+)\s*[/]\s*page$/i);
  if (m) return renderDynamic("perPage", { n: m[1] }, lang) ?? text;
  m = text.match(/^[/]\s*page$/i);
  if (m) return renderDynamic("perPageSuffix", {}, lang) ?? text;

  // 3. 页码 "Page 1 / 1"
  m = text.match(/^Page\s*(\d+)\s*[/]\s*(\d+)$/i);
  if (m) return renderDynamic("page", { a: m[1], b: m[2] }, lang) ?? text;

  // 4. 配额与连接计数
  m = text.match(/^(\d+)\s+quotas?$/i);
  if (m) return renderDynamic("quota", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)\s+connections?$/i);
  if (m) return renderDynamic("connCount", { n: m[1] }, lang) ?? text;
  m = text.match(/^Using\s+stored\s+key\(s\)\s+·\s+(\d+)\s+connections?$/i);
  if (m) return renderDynamic("usingStoredKeys", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)\s+reset\s+credits?$/i);
  if (m) return renderDynamic("resetCredit", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)\s+available$/i);
  if (m) return renderDynamic("available", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)\s+API\s+Keys?$/i);
  if (m) return renderDynamic("apiKeysCount", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)\s+enabled\s+·\s+(\d+)\s+paused$/i);
  if (m) return renderDynamic("keysStatus", { a: m[1], b: m[2] }, lang) ?? text;
  m = text.match(/^(\d+)\s+nodes\s+·\s+(\d+)\s+healthy\s+·\s+(\d+)\s+error\s+·\s+(\d+)\s+untested$/i);
  if (m) return renderDynamic("nodesSummary", { a: m[1], b: m[2], c: m[3], d: m[4] }, lang) ?? text;
  m = text.match(/^(\d+)\s+error\s+·\s+(\d+)\s+untested$/i);
  if (m) return renderDynamic("errorUntested", { a: m[1], b: m[2] }, lang) ?? text;
  m = text.match(/^(\d+)\s+connections?\s+in\s+error$/i);
  if (m) return renderDynamic("connsInError", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)\s+custom\s+models?$/i);
  if (m) return renderDynamic("customModelsCount", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)\s+models?\s+disabled$/i);
  if (m) return renderDynamic("modelsDisabled", { n: m[1] }, lang) ?? text;
  m = text.match(/^Apply\s+proxy\s+to\s+(\d+)\s+connections?$/i);
  if (m) return renderDynamic("applyProxyCount", { n: m[1] }, lang) ?? text;
  m = text.match(/^(?:One-to-one\s+)?Rotate\s+across\s+(\d+)\s+active\s+pools$/i);
  if (m) return renderDynamic("rotateAcrossPools", { n: m[1] }, lang) ?? text;
  m = text.match(/^Apply\s+to\s+(\d+)\s+connections?$/i);
  if (m) return renderDynamic("applyToConn", { n: m[1] }, lang) ?? text;
  m = text.match(/^Max\s+(\d+)\s+per\s+day$/i);
  if (m) return renderDynamic("maxPerDay", { n: m[1] }, lang) ?? text;
  m = text.match(/^Passed\s+through\s+to\s+(.+?)\s+as-is$/i);
  if (m) return renderDynamic("passthroughAlias", { a: m[1] }, lang) ?? text;
  m = text.match(/^Automated\s+quota\s+pings\s+for\s+(.+)$/i);
  if (m) return renderDynamic("autoPingSubtitle", { name: m[1] }, lang) ?? text;
  m = text.match(/^([\d,.]+[KMB]?)\s+out$/i);
  if (m) return renderDynamic("maxOutputShort", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)m ago$/i);
  if (m) return renderDynamic("relativeMinutesAgo", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)h ago$/i);
  if (m) return renderDynamic("relativeHoursAgo", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)d ago$/i);
  if (m) return renderDynamic("relativeDaysAgo", { n: m[1] }, lang) ?? text;
  m = text.match(/^Health\s+(\d+)%$/i);
  if (m) return renderDynamic("providerHealth", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)\s+providers?\s+·\s+(\d+)\s+models?$/i);
  if (m) return renderDynamic("provModelCount", { a: m[1], b: m[2] }, lang) ?? text;

  // 4.05 Local session card subtitle counts "2 tools" / "3 models" (including compact numbers like "1.2K models")
  m = text.match(/^([\d,.]+[KMB]?)\s+tools?$/i);
  if (m) return renderDynamic("agentToolCount", { n: m[1] }, lang) ?? text;
  m = text.match(/^([\d,.]+[KMB]?)\s+models?$/i);
  if (m) return renderDynamic("agentModelCount", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+) \/ (\d+) mapped$/);
  if (m) return renderDynamic("mappedModelsCount", { a: m[1], b: m[2] }, lang) ?? text;
  m = text.match(/^(\d+) enabled$/);
  if (m) return renderDynamic("advancedEnabledCount", { n: m[1] }, lang) ?? text;

  // 4.1 展开供应商 "Show all 39 providers"
  m = text.match(/^Show\s+all\s+(\d+)\s+providers$/i);
  if (m) return renderDynamic("showAllProviders", { n: m[1] }, lang) ?? text;

  // 5. 供应商凭据弹窗标题
  m = text.match(/^Add\s+(.+?)\s+API\s+Key$/i);
  if (m) return renderDynamic("addKey", { name: m[1] }, lang) ?? text;
  m = text.match(/^Add\s+(.+?)\s+Cookie\s+Value$/i);
  if (m) return renderDynamic("addCookie", { name: m[1] }, lang) ?? text;
  m = text.match(/^Add\s+(.+?)\s+Personal\s+Access\s+Token\s*\(PAT\)$/i);
  if (m) return renderDynamic("addPat", { name: m[1] }, lang) ?? text;

  // 6. 代理绑定数量与删除连接确认
  m = text.match(/^Apply\s+Proxy\s*\(\s*(\d+)\s+connections?\s*\)$/i);
  if (m) return renderDynamic("applyProxy", { n: m[1] }, lang) ?? text;
  m = text.match(/^Delete\s+(\d+)\s+connections?$/i);
  if (m) return renderDynamic("deleteConns", { n: m[1] }, lang) ?? text;
  m = text.match(/^Delete\s+(\d+)\s+connections?\?\s+This\s+cannot\s+be\s+undone\.$/i);
  if (m) return renderDynamic("deleteConnsMsg", { n: m[1] }, lang) ?? text;

  // 6.1 per-connection proxy labels (ConnectionRow / ConnectionsCard)
  m = text.match(/^Pool:\s*(.+?)\s*\(inactive\/missing\)$/i);
  if (m) return renderDynamic("connPoolMissing", { name: m[1] }, lang) ?? text;
  m = text.match(/^Pool:\s*(.+)$/i);
  if (m) return renderDynamic("connPool", { name: m[1] }, lang) ?? text;
  m = text.match(/^Legacy:\s*(.+)$/i);
  if (m) return renderDynamic("connLegacy", { url: m[1] }, lang) ?? text;
  // 6.2 auto-ping tooltip (ConnectionRow); mode segments are nested-translated.
  // The resolver follows the locale argument (not the module-level
  // currentLocale) so translateDynamicPatterns stays pure for direct callers.
  const resolveSegment = (s) => {
    const trimmed = s.trim();
    if (!trimmed) return s;
    return lookupTranslation(trimmed) ?? translateDynamicPatterns(trimmed, locale) ?? s;
  };
  m = text.match(/^Auto-ping\s+active:\s*(.+?)\.\s*Click\s+to\s+configure\.$/i);
  if (m) {
    const modes = m[1].split(/\s*\+\s*/).map(resolveSegment).join(" + ");
    return renderDynamic("autoPingActive", { modes }, lang) ?? text;
  }
  m = text.match(/^Scheduled\s*\((.+)\)$/i);
  if (m) return renderDynamic("autoPingScheduled", { summary: resolveSegment(m[1]) }, lang) ?? text;

  // 7. 社交登录连接
  m = text.match(/^Connect\s+Kiro\s+via\s+(.+)$/i);
  if (m) return renderDynamic("kiroVia", { name: m[1] }, lang) ?? text;
  m = text.match(/^Connect\s+(.+)$/i);
  if (m) return renderDynamic("connectProvider", { name: m[1] }, lang) ?? text;

  // 7.1 账号已连接动态提示
  m = text.match(/^Your\s+(.+?)\s+account\s+has\s+been\s+connected\.$/i);
  if (m) return renderDynamic("accountConnected", { name: m[1] }, lang) ?? text;

  // 7.2 筛选选择框
  if (text.trim() === "All Statuses") {
    return renderDynamic("allStatuses", {}, lang) ?? text;
  }

  // 8. 兼容节点编辑（标题有带/不带 Node 尾缀两种写法）
  m = text.match(/^Edit\s+(Anthropic|OpenAI)\s+Compatible(?:\s+Node)?$/i);
  if (m) return renderDynamic("editCompat", { kind: m[1] }, lang) ?? text;
  // 8.1 compatible-node Base URL hint (EditCompatibleNodeModal)
  m = text.match(/^Use\s+the\s+base\s+URL\s*\(ending\s+in\s+\/v1\)\s+for\s+your\s+(Anthropic|OpenAI)-compatible\s+API\.?$/i);
  if (m) return renderDynamic("compatBaseUrlHint", { kind: m[1] }, lang) ?? text;

  // 9. 代理池轮换动态提示
  m = text.match(/^Rotating\s+through\s+all\s+(\d+)\s+active\s+pools\s+in\s+order\.\s+State\s+is\s+in-memory\s*\(resets\s+on\s+restart\)\.$/i);
  if (m) return renderDynamic("rotatePools", { n: m[1] }, lang) ?? text;
  m = text.match(/^Picking\s+a\s+random\s+pool\s+from\s+(\d+)\s+active\s+pools\s+each\s+request\.$/i);
  if (m) return renderDynamic("randomPool", { n: m[1] }, lang) ?? text;

  // 10. 媒体类型配置卡片标题(窄表,未命中落到 21.2 的宽表)
  m = text.match(/^(.+?)\s+Config$/i);
  if (m) {
    const kind = pickLocalized(DYNAMIC_TEMPLATES.mediaConfigTitleKinds, m[1], lang);
    if (kind) return kind;
  }

  // 10.1 error badge with code ("3 Error (429)" on the providers list)
  m = text.match(/^(\d+)\s+Error\s*\(([^)]+)\)$/i);
  if (m) return renderDynamic("connStatErrorCode", { n: m[1], code: m[2] }, lang) ?? text;

  // 11. 媒体供应商卡片连接统计状态
  m = text.match(/^(\d+)\s+(Connected|Error|Added)$/i);
  if (m) {
    const id = { connected: "connStatConnected", error: "connStatError", added: "connStatAdded" }[m[2].toLowerCase()];
    if (id) return renderDynamic(id, { n: m[1] }, lang) ?? text;
  }

  // 12. 媒体供应商统计摘要
  m = text.match(/^\((\d+)\s+providers\s+·\s+(\d+)\s+combos\)$/i);
  if (m) return renderDynamic("comboSummary", { a: m[1], b: m[2] }, lang) ?? text;

  // Add-model titles with optional category and combo destination
  m = text.match(/^Add(?:\s+(.+?))?\s+Model(\s+to\s+Combo)?$/i);
  if (m) {
    const id = m[2]
      ? (m[1] ? "addModelCombo" : "addModelComboNoKind")
      : (m[1] ? "addModel" : "addModelNoKind");
    return renderDynamic(id, { kind: m[1] ?? "" }, lang) ?? text;
  }

  // 14. 端点与密钥:允许调用的组合/模型弹窗标题
  m = text.match(/^Allowed\s+for\s+"(.+?)"$/i);
  if (m) return renderDynamic("allowedFor", { name: m[1] }, lang) ?? text;

  // 14.1 限制密钥确认弹窗提示
  m = text.match(
    /^Restrict\s+API\s+key\s+"(.+?)"\?\s+It\s+will\s+only\s+be\s+able\s+to\s+call\s+the\s+combos\s+and\s+models\s+you\s+add\.\s+Until\s+you\s+add\s+one,\s+it\s+can\s+call\s+nothing\.$/i,
  );
  if (m) return renderDynamic("restrictKeyConfirm", { name: m[1] }, lang) ?? text;

  // 15. 组合全选与选择计数
  m = text.match(/^Select\s+all\s*\(\s*(\d+)\s*\)$/i);
  if (m) return renderDynamic("selectAll", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)\s+selected$/i);
  if (m) return renderDynamic("selectedCount", { n: m[1] }, lang) ?? text;

  // 16. 上下文与最大输出
  m = text.match(/^ctx\s*([0-9a-zA-Z.]+)\s*·\s*max\s*([0-9a-zA-Z.]+)$/i);
  if (m) return renderDynamic("ctxMax", { ctx: m[1], max: m[2] }, lang) ?? text;
  m = text.match(/^ctx\s*([0-9a-zA-Z.]+)$/i);
  if (m) return renderDynamic("ctx", { ctx: m[1] }, lang) ?? text;
  m = text.match(/^max\s*([0-9a-zA-Z.]+)$/i);
  if (m) return renderDynamic("maxOut", { n: m[1] }, lang) ?? text;

  // 16.1 model context tooltip ("claude-3 · 128k ctx" on untracked models)
  m = text.match(/^(.+?)\s*·\s*([\d,.]+)k\s+ctx$/i);
  if (m) return renderDynamic("ctxTooltip", { name: m[1], n: m[2] }, lang) ?? text;

  // 17. 组合更多模型计数
  m = text.match(/^\+(\d+)\s+more$/i);
  if (m) return renderDynamic("plusMore", { n: m[1] }, lang) ?? text;

  // 18. 回退模型提示
  m = text.match(/^No\s+models\s+in\s+pool\s*\(will\s+fallback\s+to\s*(.+?)\)$/i);
  if (m) return renderDynamic("noModelsPool", { model: m[1] }, lang) ?? text;

  // 19. 融合裁判自动选择
  m = text.match(/^Auto\s*—\s*(.+)$/i);
  if (m) return renderDynamic("autoJudge", { model: m[1] }, lang) ?? text;

  // 19.1 thinking level select option ("Thinking: Budget")
  m = text.match(/^Thinking:\s*(.+)$/i);
  if (m) return renderDynamic("thinkingLevel", { level: m[1] }, lang) ?? text;

  // 20. 配额倒计时(部件逐段查表后拼接)
  m = text.match(/^(in|expires\s+in)\s+(?:(\d+)d\s*)?(?:(\d+)h\s*)?(?:(\d+)m\s*)?(?:(\d+)s)?$/i);
  if (m) {
    const parts = [];
    for (const [id, value] of [
      ["countdownDay", m[2]], ["countdownHour", m[3]], ["countdownMinute", m[4]], ["countdownSecond", m[5]],
    ]) {
      if (value) parts.push(renderDynamic(id, { n: value }, lang) ?? value);
    }
    const timeStr = parts.join(" ");
    const id = m[1].toLowerCase().startsWith("expires") ? "countdownExpires" : "countdownIn";
    return renderDynamic(id, { time: timeStr }, lang) ?? text;
  }

  // 20.1 赠送福利包
  m = text.match(/^Bonus\s+Pack\s+(\d+)$/i);
  if (m) return renderDynamic("bonusPack", { n: m[1] }, lang) ?? text;

  // 21. CLI 工具检查与本地未安装提示
  m = text.match(/^Checking\s+(.+?)\.\.\.$/i);
  if (m) return renderDynamic("checkingTool", { name: m[1] }, lang) ?? text;
  m = text.match(/^(.+?)\s+not\s+detected\s+locally$/i);
  if (m) return renderDynamic("notDetected", { name: m[1] }, lang) ?? text;

  // 21.1 CLI 工具手动配置标题
  m = text.match(/^(.+?)\s+Configuration$/i);
  if (m) return renderDynamic("toolConfig", { name: m[1] }, lang) ?? text;

  // 21.2 供应商配置卡片标题(宽表,未命中回退原文)
  m = text.match(/^(.+?)\s+Config$/i);
  if (m) {
    const kind = pickLocalized(DYNAMIC_TEMPLATES.kindConfigKinds, m[1].trim(), lang) ?? m[1].trim();
    return renderDynamic("toolConfig", { name: kind }, lang) ?? text;
  }

  // 21.3 CLI 工具配置路径提示
  m = text.match(/^Config\s+path:\s*(.+)$/i);
  if (m) return renderDynamic("configPath", { path: m[1] }, lang) ?? text;

  // 22. 媒体供应商头部页面描述(未命中回退原文)
  m = text.match(/^Manage\s+your\s+(.+?)\s+providers$/i);
  if (m) {
    const kind = pickLocalized(DYNAMIC_TEMPLATES.manageProvidersKinds, m[1].trim(), lang) ?? m[1].trim();
    return renderDynamic("manageProvidersTitle", { kind }, lang) ?? text;
  }

  // 22.1 quota ping intro with connection name (AutoPingScheduleModal)
  m = text.match(/^Configure\s+automated\s+quota\s+pings\s+for\s+(.+?)\s+—\s+pick\s+one\s+mode\.$/i);
  if (m) return renderDynamic("quotaPingFor", { name: m[1] }, lang) ?? text;

  // 23. 视觉与音频适配器选项
  m = text.match(/^Vision\s*(?:—|-)\s*images\s*\(([^)]+)\)$/i);
  if (m) return renderDynamic("vision", { formats: m[1] }, lang) ?? text;
  m = text.match(/^Audio\s*(?:—|-)\s*audio\s+input$/i);
  if (m) return renderDynamic("audio", {}, lang) ?? text;

  // 24. 动态测试与批量操作反馈
  m = text.match(/^All\s+(\d+)\s+tests\s+passed$/i);
  if (m) return renderDynamic("allTestsPassed", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)\/(\d+)\s+passed,\s+(\d+)\s+failed$/i);
  if (m) return renderDynamic("passedFailed", { a: m[1], b: m[2], f: m[3] }, lang) ?? text;
  m = text.match(/^Cooldown\s+cleared\s+for\s+(.+)$/i);
  if (m) return renderDynamic("cooldownCleared", { name: m[1] }, lang) ?? text;
  m = text.match(/^Deleted\s+(\d+)\s+connection\(s\),\s*(\d+)\s+failed\.$/i);
  if (m) return renderDynamic("deletedConnsFailed", { a: m[1], f: m[2] }, lang) ?? text;
  m = text.match(/^Deleted\s+with\s+(\d+)\s+failures?\.$/i);
  if (m) return renderDynamic("deletedFailures", { n: m[1] }, lang) ?? text;
  m = text.match(/^Successfully\s+added\s+(\d+)\s+models$/i);
  if (m) return renderDynamic("addedModels", { n: m[1] }, lang) ?? text;
  m = text.match(/^Cannot\s+delete:\s*(\d+)\s+connection\(s\)\s+are\s+still\s+using\s+this\s+pool\.$/i);
  if (m) return renderDynamic("cannotDeletePool", { n: m[1] }, lang) ?? text;
  m = text.match(/^Health\s+check\s+done\.\s+Alive:\s*(\d+),\s*Dead:\s*(\d+)$/i);
  if (m) return renderDynamic("healthCheckDone", { alive: m[1], dead: m[2] }, lang) ?? text;
  m = text.match(/^Disabled\s+(\d+)\s+dead\s+proxies$/i);
  if (m) return renderDynamic("disabledDeadProxies", { n: m[1] }, lang) ?? text;
  m = text.match(/^Batch\s+import\s+completed:\s+Created\s+(\d+),\s*Skipped\s+(\d+),\s*Failed\s+(\d+)$/i);
  if (m) return renderDynamic("batchImport", { c: m[1], s: m[2], f: m[3] }, lang) ?? text;

  // 24.1 model management confirms and request failures
  m = text.match(/^Disable\s+all\s+(\d+)\s+model\(s\)\?$/i);
  if (m) return renderDynamic("disableAllModels", { n: m[1] }, lang) ?? text;
  m = text.match(/^Request\s+failed:\s*(\d+)$/i);
  if (m) return renderDynamic("requestFailedStatus", { code: m[1] }, lang) ?? text;
  m = text.match(/^failed:\s*(.+)$/i);
  if (m) return renderDynamic("failedWithDetail", { detail: m[1] }, lang) ?? text;

  // 25. 动态删除确认弹窗
  m = text.match(/^Delete\s+combo\s+"(.+?)"\?$/i);
  if (m) return renderDynamic("deleteCombo", { name: m[1] }, lang) ?? text;

  // 25.1 compatible node delete confirm
  m = text.match(/^Delete\s+this\s+(Anthropic|OpenAI)\s+Compatible\s+node\?$/i);
  if (m) return renderDynamic("deleteCompatNode", { kind: m[1] }, lang) ?? text;

  // 26. 组合生成与预览动态提示
  m = text.match(/^No\s+(.+?)\s+models\s+available\s+to\s+generate\.$/i);
  if (m) return renderDynamic("noModelsToGen", { kind: m[1] }, lang) ?? text;
  m = text.match(/^All\s+(\d+)\s+(.+?)\s+combos\s+already\s+exist\.\s+Nothing\s+to\s+create\.$/i);
  if (m) return renderDynamic("allCombosExist", { n: m[1], kind: m[2] }, lang) ?? text;
  m = text.match(/^Failed\s+to\s+generate\s+(.+)$/i);
  if (m) return renderDynamic("failedToGen", { name: m[1] }, lang) ?? text;
  m = text.match(/^Failed\s+to\s+preview\s+(.+)$/i);
  if (m) return renderDynamic("failedToPreview", { name: m[1] }, lang) ?? text;

  // 27. 自定义请求头校验动态提示
  m = text.match(/^Invalid\s+header\s+name:\s*(.+)$/i);
  if (m) return renderDynamic("invalidHeader", { name: m[1] }, lang) ?? text;
  m = text.match(/^Header\s+(.+?)\s+cannot\s+be\s+overridden$/i);
  if (m) return renderDynamic("headerNoOverride", { name: m[1] }, lang) ?? text;
  m = text.match(/^Duplicate\s+header\s+name:\s*(.+)$/i);
  if (m) return renderDynamic("dupHeader", { name: m[1] }, lang) ?? text;

  // 28. 连接更新失败动态提示
  m = text.match(/^Updated\s+with\s+(\d+)\s+failed\s+request\(s\)\.$/i);
  if (m) return renderDynamic("updatedFailedReqs", { n: m[1] }, lang) ?? text;

  // 29. 独立单词 combo
  if (text.toLowerCase() === "combo") {
    return renderDynamic("comboWord", {}, lang) ?? text;
  }

  // 30. 服务类型全大写标签(未命中落到后续规则)
  const upperKind = pickLocalized(DYNAMIC_TEMPLATES.upperKindKinds, text.toUpperCase(), lang);
  if (upperKind) return upperKind;

  // 30.1 "— KIND" heading suffix (ModelsCard), kind mapped through the same table
  m = text.match(/^—\s*(.+)$/);
  if (m) {
    const kind = pickLocalized(DYNAMIC_TEMPLATES.upperKindKinds, m[1].trim().toUpperCase(), lang) ?? m[1].trim();
    return renderDynamic("modelsKindSuffix", { kind }, lang) ?? text;
  }

  // 31. 自定义节点标签
  m = text.match(/^Custom\s*·\s*(.+)$/i);
  if (m) return renderDynamic("customPrefix", { name: m[1] }, lang) ?? text;

  // 32. 模型卡片标题(类别词先过 30 的词条映射)
  m = text.match(/^Models\s*(?:—|-)\s*(.+)$/i);
  if (m) {
    const kind = pickLocalized(DYNAMIC_TEMPLATES.upperKindKinds, m[1].trim().toUpperCase(), lang) ?? m[1].trim();
    return renderDynamic("modelsKind", { kind }, lang) ?? text;
  }

  // 33. Google Search Grounding 与 AI Studio 免费层提示
  if (text.includes("Google Search grounding through an Antigravity OAuth account")) {
    return renderDynamic("grounding", {}, lang) ?? text;
  }
  m = text.match(/^Free\s+tier:\s*(\d+)\s+RPM,\s*([0-9a-zA-Z.]+)\s+tokens\/day\s+on\s+(.+?)\s+via\s+AI\s+Studio\.$/i);
  if (m) return renderDynamic("freeTier", { n: m[1], tokens: m[2], provider: m[3] }, lang) ?? text;

  // 34. 配额周期名称
  const quotaPeriod = pickLocalized(DYNAMIC_TEMPLATES.quotaPeriodKinds, text.toLowerCase(), lang);
  if (quotaPeriod) return quotaPeriod;

  // 35. 扩展组件动态文案(方括号形态)
  m = text.match(/^Uninstall\s+\[(.+?)\]$/i);
  if (m) return renderDynamic("uninstallExtra", { name: m[1] }, lang) ?? text;
  m = text.match(/^Remove\s+\[(.+?)\]$/i);
  if (m) return renderDynamic("removeExtra", { name: m[1] }, lang) ?? text;
  m = text.match(/^Remove\s+\[(.+?)\]\s+and\s+its\s+packages\?$/i);
  if (m) return renderDynamic("removeExtraPkg", { name: m[1] }, lang) ?? text;
  m = text.match(/^Install\s+\[(.+?)\]$/i);
  if (m) return renderDynamic("installExtra", { name: m[1] }, lang) ?? text;

  // 36. 压缩说明文本切片与整句兜底匹配
  if (text.includes("enables AST compression (Python/JS/TS/Go/Rust/Java/C/C++/Perl)")) {
    return renderDynamic("compressAst", {}, lang) ?? text;
  }
  if (text.includes("enables the Kompress-v2 HF model for prose/agentic traces")) {
    return renderDynamic("compressKompress", {}, lang) ?? text;
  }
  if (text.includes("Installing adds the package; use on/off to activate it")) {
    return renderDynamic("compressFull", {}, lang) ?? text;
  }

  // 37. models.dev 外部集成动态模式
  m = text.match(/^(\d[\d,]*)\s*models\s+tracked$/i);
  if (m) return renderDynamic("modelsTracked", { n: m[1] }, lang) ?? text;
  m = text.match(/^Synchronized\s+(\d[\d,]*)\s+models\s+from\s+models\.dev$/i);
  if (m) return renderDynamic("syncModels", { n: m[1] }, lang) ?? text;
  m = text.match(/^Updated\s+(\d{4}[-/.]\d{1,2}[-/.]\d{1,2}.*|\d{1,2}\/\d{1,2}\/\d{2,4}.*)$/i);
  if (m) return renderDynamic("updatedDate", { date: m[1] }, lang) ?? text;

  // 38. 用量/配额服务的动态错误消息
  // Messages from engine/services/usage/ include status codes or upstream errors
  // Translate them with interpolated templates
  // 匹配顺序:先长后短,避免「X error」把「X usage API error (403)」吃掉。
  m = text.match(/^already\s+checked\s+in\s+today\.?$/i);
  if (m) return renderDynamic("alreadyCheckedIn", {}, lang) ?? text;
  m = text.match(/^HTTP\s+(\d+):\s*(.+)$/i);
  if (m) return renderDynamic("httpErrorWithDetail", { code: m[1], detail: translateInLocale(m[2], locale) }, lang) ?? text;
  m = text.match(/^Check-?in\s+(?:failed|error):\s*(.+)$/i);
  if (m) return renderDynamic("checkinFailedDetail", { detail: translateInLocale(m[1], locale) }, lang) ?? text;
  m = text.match(/^(.+?)\s+check-?in\s+status\s+API\s+error\s*\(([^)]+)\)\.?(.*)$/i);
  if (m) {
    const tail = m[3]?.trim();
    return renderDynamic("providerCheckinStatusError", { who: m[1], code: m[2], tail: tail ? `〜${tail}` : "。" }, lang) ?? text;
  }
  m = text.match(/^(.+?)\s+check-?in\s+API\s+error\s*\(([^)]+)\)\.?(.*)$/i);
  if (m) {
    const tail = m[3]?.trim();
    return renderDynamic("providerCheckinError", { who: m[1], code: m[2], tail: tail ? `〜${tail}` : "。" }, lang) ?? text;
  }
  m = text.match(/^(.+?)\s+check-?in\s+status\s+error:\s*(.+)$/i);
  if (m) return renderDynamic("providerCheckinStatusCtxError", { who: m[1], detail: m[2] }, lang) ?? text;
  m = text.match(/^(.+?)\s+check-?in\s+error:\s*(.+)$/i);
  if (m) return renderDynamic("providerCheckinCtxError", { who: m[1], detail: m[2] }, lang) ?? text;
  m = text.match(/^(.+?)\s+balance\s+error:\s*(.+)$/i);
  if (m) return renderDynamic("providerBalanceCtxError", { who: m[1], detail: m[2] }, lang) ?? text;
  m = text.match(/^(.+?)\s+(?:usage|balance|credits|billing|quota|subscriptions?)\s+API\s+error\s*\(([^)]+)\)\.?(.*)$/i);
  if (m) {
    const tail = m[3]?.trim();
    return renderDynamic("providerUsageError", { who: m[1], code: m[2], tail: tail ? `〜${tail}` : "。" }, lang) ?? text;
  }
  m = text.match(/^(.+?)\s+error:\s*(.+)$/i);
  if (m) return renderDynamic("providerCtxError", { who: m[1], detail: m[2] }, lang) ?? text;
  m = text.match(/^(.+?)\s+connected\.?\s*Unable to fetch usage:?\s*(.+)$/i);
  if (m) return renderDynamic("unableToFetchUsage", { who: m[1], detail: m[2] }, lang) ?? text;
  m = text.match(/^(.+?)\s+connected\.?\s*Usage API temporarily unavailable\s*\(([^)]+)\)\.?$/i);
  if (m) return renderDynamic("usageTempUnavailable", { who: m[1], code: m[2] }, lang) ?? text;
  m = text.match(/^(.+?)\s*\(([^)]+)\)\s*credential not available\.?$/i);
  if (m) return renderDynamic("credentialNotAvailable", { who: m[1], id: m[2] }, lang) ?? text;
  m = text.match(/^(.+?)\s+connected\.?\s*Usage fetch returned\s*(\d+)\.?$/i);
  if (m) return renderDynamic("usageFetchReturned", { who: m[1], code: m[2] }, lang) ?? text;
  m = text.match(/^(.+?)\s+quota\s+error:\s*(.+)$/i);
  if (m) return renderDynamic("quotaApiError", { who: m[1], detail: m[2] }, lang) ?? text;
  m = text.match(/^API Error\s+([^:]+):\s*(.+)$/i);
  if (m) return renderDynamic("apiErrorWithStatus", { code: m[1], detail: m[2] }, lang) ?? text;

  // 纯状态码措辞(无 provider 前缀)
  m = text.match(/^Failed to fetch quota$/i);
  if (m) return renderDynamic("quotaFetchFailed", {}, lang) ?? text;

  // usage endpoint error (500) —— 「endpoint」与「API」措辞不同,需单独匹配
  m = text.match(/^(.+?)\s+usage\s+endpoint\s+error\s*\(([^)]+)\)\.?$/i);
  if (m) return renderDynamic("usageEndpointError", { who: m[1], code: m[2] }, lang) ?? text;

  // 会话/限额标签
  m = text.match(/^Session\s*\((\d+)h\)$/i);
  if (m) return renderDynamic("sessionHours", { n: m[1] }, lang) ?? text;
  m = text.match(/^Limit\s*\((\d+)\)$/i);
  if (m) return renderDynamic("limitNumber", { n: m[1] }, lang) ?? text;

  // 39. 安全拦截提示:原因句单独入词典,直查后拼接前缀
  m = text.match(/^Security\s+required:\s+(.+)$/);
  if (m) {
    const reason = translationMap[m[1].trim()] ?? m[1];
    return (renderDynamic("securityRequiredPrefix", {}, lang) ?? "") + reason;
  }

  // 40. 端点与密钥:允许列表移除提示(方括号形态已在 35 处理)
  m = text.match(/^Remove\s+(.+)$/);
  if (m) return renderDynamic("removeEntry", { name: m[1] }, lang) ?? text;

  // 41. 暂停密钥确认弹窗
  m = text.match(
    /^Pause\s+API\s+key\s+"(.+?)"\?\s+This\s+key\s+will\s+stop\s+working\s+immediately\s+but\s+can\s+be\s+resumed\s+later\.$/i,
  );
  if (m) return renderDynamic("pauseKeyConfirm", { name: m[1] }, lang) ?? text;

  // 43. 模型数量计数(模型选择弹窗)
  m = text.match(/^(\d+)\s+models$/);
  if (m) return renderDynamic("modelsCount", { n: m[1] }, lang) ?? text;

  // 44. 括号内已选计数(模型选择弹窗批量操作行)
  m = text.match(/^\((\d+)\s+selected\)$/);
  if (m) return `(${renderDynamic("selectedCount", { n: m[1] }, lang)})`;

  // 45. 取消全选按钮(模型选择弹窗)
  m = text.match(/^Deselect\s+All\s*\(\s*(\d+)\s*\)$/);
  if (m) return renderDynamic("deselectAll", { n: m[1] }, lang) ?? text;

  // 46. 通配按钮 tooltip(移除形态)
  m = text.match(/^Click\s+to\s+remove\s+wildcard\s+(.+)$/);
  if (m) return renderDynamic("wildcardRemove", { value: m[1] }, lang) ?? text;

  // 47. 通配按钮 tooltip(允许形态:提供方名 + 通配值)
  m = text.match(/^Click\s+to\s+allow\s+all\s+models\s+from\s+(.+?)\s+\((.+)\)$/);
  if (m) return renderDynamic("wildcardAllow", { name: m[1], value: m[2] }, lang) ?? text;

  // 48. 组合名称自动前缀提示(ComboFormModal)
  m = text.match(/^Auto-prefixed\s+with\s+"(.+)"\.\s*$/);
  if (m) return renderDynamic("autoPrefixed", { value: m[1] }, lang) ?? text;

  // 49. 本地会话三口径卡的请求数与数据来源说明（动态数字 + 来源后缀）
  m = text.match(/^([\d,]+)\s+requests\s+·\s+local logs$/);
  if (m) return renderDynamic("agentDirectSub", { n: m[1] }, lang) ?? text;
  m = text.match(/^([\d,]+)\s+requests\s+·\s+gateway stats$/);
  if (m) return renderDynamic("agentViaSub", { n: m[1] }, lang) ?? text;
  m = text.match(/^([\d,]+)\s+requests\s+·\s+(~.*)$/);
  if (m) return renderDynamic("agentTotalSub", { n: m[1], cost: m[2] }, lang) ?? text;

  // 50. 缓存率卡片的悬停提示 "49,460,000 cached / 86,000,000 input tokens"
  m = text.match(/^([\d,]+)\s+cached\s*\/\s*([\d,]+)\s+input\s+tokens$/);
  if (m) return renderDynamic("agentCacheTip", { hit: m[1], total: m[2] }, lang) ?? text;

  // 51. Generic: error prefix / relative time / account suffix / monthly quota
  m = text.match(/^Error:\s*(\S+)$/);
  if (m) return renderDynamic("errCode", { code: m[1] }, lang) ?? text;
  m = text.match(/^(\d+)\s*([mhd])\s+ago$/i);
  if (m) return renderDynamic(`timeAgo${m[2].toUpperCase()}`, { n: m[1] }, lang) ?? text;
  m = text.match(/^Account (.{8})\.\.\.$/);
  if (m) return renderDynamic("accountIdShort", { id: m[1] }, lang) ?? text;
  m = text.match(/^([\d,]+)\s*\/\s*mo$/);
  if (m) return renderDynamic("perMonth", { n: m[1] }, lang) ?? text;

  // 52. Quota reset credit chain (Claude/Codex): the limit segment is looked up word by word, the profile label as a whole
  const renderLimitNames = (names) =>
    names
      .split(" + ")
      .map((s) => translationMap[s.trim()] ?? s.trim())
      .join(" + ");
  const renderProfileLabel = (label, l) => {
    if (label === "default profile") return translationMap[label] ?? label;
    const pm = label.match(/^profile "(.+)"$/);
    if (pm) return renderDynamic("profileName", { name: pm[1] }, l) ?? label;
    return label;
  };
  m = text.match(/^(\d+) resets? left$/);
  if (m) return renderDynamic("resetsLeft", { n: m[1] }, lang) ?? text;
  m = text.match(/^Weekly reset day: (.+)$/);
  if (m) return renderDynamic("weeklyResetDay", { date: m[1] }, lang) ?? text;
  m = text.match(/^Use your reset now \((\d+) left, use by (.+?)\) · refills (.+?) limits$/);
  if (m)
    return renderDynamic("useResetNow", { n: m[1], date: m[2], limits: renderLimitNames(m[3]) }, lang) ?? text;
  m = text.match(/^Use one (.+?)\. Available: (\d+)$/);
  if (m) return renderDynamic("useOneResetAvail", { label: translationMap[m[1]] ?? m[1], n: m[2] }, lang) ?? text;
  m = text.match(/^No (.+?)s available$/);
  if (m) return renderDynamic("noResetAvail", { label: translationMap[m[1]] ?? m[1] }, lang) ?? text;
  m = text.match(/^Use one (.+?)\. (\d+) available\.$/);
  if (m) return renderDynamic("useOneResetAvailTail", { label: translationMap[m[1]] ?? m[1], n: m[2] }, lang) ?? text;
  m = text.match(
    /^Refills your (.+?) limits now for (.+?) · your weekly reset day stays (.+?)\. This cannot be undone\. Resets left: (\d+)\.$/,
  );
  if (m)
    return renderDynamic(
      "refillsConfirm",
      {
        limits: renderLimitNames(m[1]),
        label: m[2] === "this account" ? translationMap["this account"] ?? m[2] : m[2],
        date: m[3],
        n: m[4],
      },
      lang,
    ) ?? text;
  m = text.match(/^Use 1 (.+?) for (.+?)\. This cannot be undone\. Remaining credits: (\d+)\.$/);
  if (m)
    return renderDynamic(
      "useOneForConfirm",
      {
        credit: translationMap[m[1]] ?? m[1],
        label: m[2] === "this account" ? translationMap["this account"] ?? m[2] : m[2],
        n: m[3],
      },
      lang,
    ) ?? text;
  m = text.match(/^No (active|turned off|matching) accounts found for (.+?)\.$/);
  if (m) {
    const statusWord =
      lang === "tw"
        ? { active: translationMap["active"] ?? "活躍", "turned off": "已停用", matching: "符合的" }[m[1]]
        : { active: translationMap["active"] ?? "活跃", "turned off": "已停用", matching: "匹配的" }[m[1]];
    return renderDynamic("noAccountsFor", { provider: m[2], status: statusWord }, lang) ?? text;
  }
  m = text.match(/^(\d+)d\s+(\d+)h$/);
  if (m) return renderDynamic("bareCountdownDH", { d: m[1], h: m[2] }, lang) ?? text;
  m = text.match(/^(\d+)h$/);
  if (m) return renderDynamic("bareCountdownH", { n: m[1] }, lang) ?? text;
  m = text.match(/^(.+?) limits$/);
  if (m) {
    const limitNames = m[1].split(" + ").map((s) => translationMap[s.trim()]);
    // Only rewrite when every segment is a known limit name; otherwise the
    // result would be half translated ("Foo 限额")
    if (limitNames.every((name) => name !== undefined)) {
      return `${limitNames.join(" + ")}${lang === "tw" ? " 限額" : " 限额"}`;
    }
  }

  // 53. Quota table
  m = text.match(/^([\d,]+) used · Unlimited$/);
  if (m) return renderDynamic("usedUnlimited", { n: m[1] }, lang) ?? text;
  m = text.match(/^Balance: ([\d.]+) (\w+)$/);
  if (m) return renderDynamic("balanceCurrency", { amount: m[1], currency: m[2] }, lang) ?? text;
  m = text.match(/^Balance: ([\d.]+)$/);
  if (m) return renderDynamic("balancePlain", { amount: m[1] }, lang) ?? text;
  m = text.match(/^Open usage details: (\S+)$/);
  if (m) return renderDynamic("openUsageUrl", { url: m[1] }, lang) ?? text;
  m = text.match(/^Open usage details for (.+)$/);
  if (m) return renderDynamic("openUsageFor", { name: m[1] }, lang) ?? text;

  // 54. Proxy pool bulk actions
  m = text.match(/^Delete proxy pool "(.+)"\?$/);
  if (m) return renderDynamic("deletePoolConfirm", { name: m[1] }, lang) ?? text;
  m = text.match(/^Delete (\d+) proxy pool\(s\)\?$/);
  if (m) return renderDynamic("deleteProxyPools", { n: m[1] }, lang) ?? text;
  m = text.match(/^(Activated|Deactivated) (\d+)(?:, failed (\d+))?$/);
  if (m) {
    const id = `${m[1].toLowerCase()}${m[3] ? "Fail" : "Ok"}`;
    return renderDynamic(id, { n: m[2], f: m[3] }, lang) ?? text;
  }
  m = text.match(/^Deleted (\d+)(?:, (\d+) bound)?(?:, (\d+) failed)?$/);
  if (m) {
    const id = `deletedPools${m[2] && m[3] ? "BoundFailed" : m[2] ? "Bound" : m[3] ? "Failed" : "Ok"}`;
    return renderDynamic(id, { n: m[1], b: m[2], f: m[3] }, lang) ?? text;
  }
  m = text.match(/^Alive: (\d+), Dead: (\d+)\.\n\nDisable (\d+) dead proxies\?$/);
  if (m) return renderDynamic("deadProxyConfirm", { alive: m[1], dead: m[2] }, lang) ?? text;
  m = text.match(/^Invalid proxy format:\n((?:Line \d+: .*(?:\n|$))+)$/);
  if (m) {
    const prefix = renderDynamic("invalidProxyPrefix", {}, lang) ?? "Invalid proxy format:";
    const lines = m[1]
      .split("\n")
      .map((line) => {
        const lm = line.match(/^Line (\d+): (.*)$/);
        return lm ? renderDynamic("importLineError", { n: lm[1], msg: translate(lm[2].trim()) }, lang) ?? line : line;
      })
      .join("\n");
    return prefix + lines;
  }
  m = text.match(/^Checking (\d+)\/(\d+)$/);
  if (m) return renderDynamic("checkingProgress", { a: m[1], b: m[2] }, lang) ?? text;

  // 55. Agent quick-setup tool cards and detail page
  m = text.match(/^Select model for (.+)$/);
  if (m) return renderDynamic("selectModelFor", { name: m[1] }, lang) ?? text;
  m = text.match(/^Restart (.+?) to apply changes$/i);
  if (m) return renderDynamic("restartToApply", { name: m[1] }, lang) ?? text;
  m = text.match(/^Combo "(.+)" created and added\.$/);
  if (m) return renderDynamic("comboCreatedAdded", { name: m[1] }, lang) ?? text;
  m = text.match(/^Select (.+?) Model$/);
  if (m) return renderDynamic("selectLabelModel", { label: m[1] }, lang) ?? text;
  m = text.match(/^(.+?) \(inherit\)$/);
  if (m) return renderDynamic("inheritPlaceholder", { model: m[1] }, lang) ?? text;
  m = text.match(/^default \((.+)\)$/);
  if (m) return renderDynamic("defaultInherit", { model: m[1] }, lang) ?? text;
  m = text.match(/^·\s*([\d,.]+)K\s+ctx$/i);
  if (m) return renderDynamic("ctxSuffixK", { n: m[1] }, lang) ?? text;
  m = text.match(/^(\d+) installed$/);
  if (m) return renderDynamic("installedCount", { n: m[1] }, lang) ?? text;
  m = text.match(/^Default profile — (.+)$/);
  if (m) return renderDynamic("defaultProfileTitle", { status: translateInLocale(m[1], locale) }, lang) ?? text;
  m = text.match(/^(.+?) — (Connected|Other endpoint|Not configured|Not installed|Unknown|Guide)$/);
  if (m) return renderDynamic("namedProfileStatus", { name: m[1], status: translateInLocale(m[2], locale) }, lang) ?? text;
  m = text.match(/^Settings applied to (.+?)!$/);
  if (m) return renderDynamic("settingsAppliedProfile", { label: renderProfileLabel(m[1], lang) }, lang) ?? text;
  m = text.match(/^Settings reset for (.+?)!$/);
  if (m) return renderDynamic("settingsResetProfile", { label: renderProfileLabel(m[1], lang) }, lang) ?? text;
  m = text.match(
    /^"(.+?)" is not an Orlaya endpoint\. Select the local, Cloud Endpoint or a saved Orlaya endpoint before applying to all profiles\.$/,
  );
  if (m) return renderDynamic("notOrlayaEndpoint", { url: m[1] }, lang) ?? text;
  m = text.match(/^Endpoint and API key applied to (\d+) profile\(s\)\.$/);
  if (m) return renderDynamic("endpointAppliedProfiles", { n: m[1] }, lang) ?? text;
  m = text.match(/^Updated (\d+) profile\(s\), skipped (\d+): (.+)$/);
  if (m) return renderDynamic("updatedSkippedProfiles", { n: m[1], m: m[2], detail: m[3] }, lang) ?? text;
  m = text.match(/^Select Model for Hermes Agent — (.+)$/);
  if (m) return renderDynamic("hermesRoleTitle", { role: translateInLocale(m[1], locale) }, lang) ?? text;

  // 56. Model combos
  m = text.match(/^Generate (.+)$/);
  if (m) return renderDynamic("generateFor", { name: m[1] }, lang) ?? text;
  m = text.match(
    /^Create (\d+) combos? named like (.+?) model IDs \(seeded with cu\/… or cc\/…\)\. (\d+) already exist and will be skipped\. You can edit any combo afterward to add fallbacks\.$/,
  );
  if (m) return renderDynamic("createCombosConfirm", { n: m[1], source: m[2], s: m[3] }, lang) ?? text;
  m = text.match(/^Delete (\d+) selected combos?\? This cannot be undone\.$/);
  if (m) return renderDynamic("deleteSelectedCombos", { n: m[1] }, lang) ?? text;
  m = text.match(/^Enable (.+?) adapter$/);
  if (m) return renderDynamic("enableAdapter", { name: m[1] }, lang) ?? text;
  m = text.match(/^Round-robin (.+?) adapter$/);
  if (m) return renderDynamic("roundRobinAdapter", { name: m[1] }, lang) ?? text;
  m = text.match(/^Select combo (.+)$/);
  if (m) return renderDynamic("selectCombo", { name: m[1] }, lang) ?? text;
  m = text.match(/^Select (.+)$/);
  if (m) {
    // Only placeholder-style selections are templated; a full sentence that
    // happens to start with "Select" must not be half-translated
    const candidate = m[1].trim();
    const looksLikeSentence =
      /^(the|a|an|this|that|these|those|how|what|which|when|where|why|to|from|for)\b/i.test(candidate);
    if (!looksLikeSentence) {
      return renderDynamic("selectName", { name: candidate }, lang) ?? text;
    }
  }

  // 57. OAuth modal
  m = text.match(/^(.+?) IDE not detected\.$/);
  if (m) return renderDynamic("ideNotDetected", { name: m[1] }, lang) ?? text;
  m = text.match(/^Install (.+?) IDE to get the token, or use "Sign in with browser"\.$/);
  if (m) return renderDynamic("installIdeToken", { name: m[1] }, lang) ?? text;
  m = text.match(/^Failed to start (.+?) callback server$/);
  if (m) return renderDynamic("failedCallbackServer", { name: m[1] }, lang) ?? text;

  // 58. Auto-detect schedule
  m = text.match(/^Daily slots \((.+)\)$/);
  if (m) return renderDynamic("dailySlots", { tz: m[1] }, lang) ?? text;
  m = text.match(/^Covers (.+?) – (.+?), then pauses until (.+?) next day\.$/);
  if (m) return renderDynamic("coversUntil", { a: m[1], b: m[2], c: m[3] }, lang) ?? text;

  // 59. Usage auto-refresh and tool/model combo counts
  m = text.match(/^Auto-refresh \((\d+)s\)$/);
  if (m) return renderDynamic("autoRefreshInterval", { n: m[1] }, lang) ?? text;
  m = text.match(/^([\d,.]+[KMB]?) tools · ([\d,.]+[KMB]?) models$/i);
  if (m) return renderDynamic("toolsModelsTitle", { a: m[1], b: m[2] }, lang) ?? text;

  // 60. Speedtest
  m = text.match(/^Speedtest request failed \((\d+)\): ([\s\S]+)$/);
  if (m) return renderDynamic("speedtestFailed", { status: m[1], detail: m[2] }, lang) ?? text;
  m = text.match(/^(\d+) protocols supported$/);
  if (m) return renderDynamic("protocolsSupported", { n: m[1] }, lang) ?? text;
  m = text.match(/^(.+?) · benchmark model$/);
  if (m) return renderDynamic("benchmarkModelTitle", { name: m[1] }, lang) ?? text;
  m = text.match(/^File saved to: (.+)$/);
  if (m) return renderDynamic("fileSavedTo", { path: m[1] }, lang) ?? text;
  m = text.match(/^Benchmark history exported as (.+)$/);
  if (m) return renderDynamic("exportedAs", { name: m[1] }, lang) ?? text;
  m = text.match(/^Export failed: (.+)$/);
  if (m) return renderDynamic("exportFailedMsg", { detail: m[1] }, lang) ?? text;
  m = text.match(/^e\.g\. (https?:\S+)$/);
  if (m) return renderDynamic("egUrl", { url: m[1] }, lang) ?? text;
  m = text.match(/^Benchmark failed: (.+)$/);
  if (m) return renderDynamic("benchmarkErrorLabel", { name: m[1] }, lang) ?? text;
  m = text.match(/^Setting up (.+?) authentication$/);
  if (m) return renderDynamic("settingUpAuth", { name: m[1] }, lang) ?? text;

  // 61. Provider compatible models
  m = text.match(/^Choose (.+?) or (.+?)\.$/);
  if (m) return renderDynamic("chooseOr", { a: m[1], b: m[2] }, lang) ?? text;
  m = text.match(/^Add (.+?)-compatible models manually or import them from the \/models endpoint\.$/);
  if (m) return renderDynamic("addCompatManually", { kind: m[1] }, lang) ?? text;

  // 63. Model card capability badges and model test errors
  m = text.match(/^([\d,.]+[KMB]?)\s+out$/i);
  if (m) return renderDynamic("maxOutputTag", { n: m[1] }, lang) ?? text;
  m = text.match(/^([\d,]+)\s+max\s+output\s+tokens$/i);
  if (m) return renderDynamic("maxOutputTooltip", { n: m[1] }, lang) ?? text;
  m = text.match(/^([\d,]+)\s+tokens\s+context\s+window$/i);
  if (m) return renderDynamic("contextWindowTooltip", { n: m[1] }, lang) ?? text;
  m = text.match(/^Provider status\s+([^:]+):\s*([\s\S]+)$/);
  if (m) return renderDynamic("providerStatusError", { status: m[1], detail: translateInLocale(m[2], locale) }, lang) ?? text;
  m = text.match(/^No active credentials for provider:\s*(.+)$/i);
  if (m) return renderDynamic("noActiveCredentialsFor", { provider: m[1] }, lang) ?? text;
  m = text.match(
    /^No active browser session found for this account; synced (.+) instead\. Sign in to this account in your browser and try again\.$/,
  );
  if (m) return renderDynamic("syncedOtherBrowserAccount", { name: m[1] }, lang) ?? text;

  return text;
}

// Resolve a captured fragment in the caller's locale instead of the module
// default, so explicit-locale callers (tests, SSR) stay consistent
function translateInLocale(text, locale) {
  const trimmed = String(text || "").trim();
  if (!trimmed || locale === "en") return text;
  return lookupTranslation(trimmed) ?? translateDynamicPatterns(trimmed, locale) ?? text;
}

// Translate text - exported for use in components
export function translate(text) {
  if (!text || typeof text !== "string") return text;
  const trimmed = text.trim();
  if (!trimmed) return text;
  if (currentLocale === "en") return text;
  const translated = lookupTranslation(trimmed);
  if (translated) return translated;
  return translateDynamicPatterns(trimmed, currentLocale);
}

// Get current locale - exported for use in components
export function getCurrentLocale() {
  return currentLocale;
}

// Test-only injection: node-side unit tests cannot run loadTranslations()'s
// fetch, so rules that resolve captured words through translate() need the
// real dictionary injected before translateDynamicPatterns is exercised.
export function injectTranslationMapForTests(map: Record<string, string>) {
  // Refuse outside the test runner so the hook cannot rewrite UI copy at runtime
  const isTestEnv =
    typeof process !== "undefined" &&
    (process.env.NODE_ENV === "test" || process.env.VITEST === "true");
  if (!isTestEnv) {
    throw new Error("injectTranslationMapForTests is only available in tests");
  }
  applyTranslationMap(map);
}

/**
 * 把当前应用语言同步到 `<html lang>`。
 *
 * 为何在客户端做、而不是让根布局 SSR 直接吐对：布局是服务端组件，而语言来自
 * 壳层注入的 cookie，读它就得用 `cookies()` → 整个 `/dashboard` 从静态预渲染
 * 被拉成动态渲染；而且**首启那次仍读不到**（cookie 由 document-start 脚本写，
 * 晚于 HTTP 响应到达）。代价与收益不成比例，故就地校正（ADR 0008 的已知取舍）。
 *
 * 静态 HTML 里的 `lang="en"` 是回退值（= DEFAULT_LOCALE），不是错误。
 */
function applyDocumentLang() {
  if (typeof document === "undefined") return;
  try {
    document.documentElement.lang = currentLocale;
  } catch {
    /* 忽略 */
  }
}

// Register callback for locale changes
export function onLocaleChange(callback) {
  reloadCallbacks.push(callback);
  return () => {
    reloadCallbacks = reloadCallbacks.filter(cb => cb !== callback);
  };
}

// Process text node
export function processTextNode(node) {
  const current = node.nodeValue;
  if (!current || !current.trim()) return;

  // Skip if parent is script, style, code, or structural elements
  const parent = node.parentElement;
  if (!parent) return;

  // Skip if parent or any ancestor has data-i18n-skip attribute
  let element = parent;
  while (element) {
    if (element.hasAttribute && element.hasAttribute('data-i18n-skip')) {
      return;
    }
    element = element.parentElement;
  }

  const tagName = parent.tagName?.toLowerCase();

  // Skip elements that don't allow text nodes
  const skipTags = [
    "script", "style", "code", "pre",
    "colgroup", "select", "datalist", "optgroup"
  ];

  if (skipTags.includes(tagName)) return;

  // 跳过 Material Symbols 与 Material Icons 图标字体节点，防止图标名称被翻译
  const classList = parent.classList;
  if (
    classList &&
    (classList.contains("material-symbols-outlined") ||
      classList.contains("material-symbols-rounded") ||
      classList.contains("material-symbols-sharp") ||
      classList.contains("material-icons"))
  ) {
    return;
  }

  // React reuses text nodes and rewrites their value on re-render (a
  // characterData mutation, no childList event). When the current value is
  // neither our last translation nor the recorded original, it is fresh
  // source text — re-capture it as the new original before translating.
  const isOurTranslation = (node._translated != null && current === node._translated) || (node._i18nApplied != null && current === node._i18nApplied);
  const isSameAsOriginal = current === node._originalText;
  if (!isOurTranslation && !isSameAsOriginal) {
    node._originalText = current;
  }
  if (node._originalText == null) node._originalText = current;

  // Translate from the recorded original so locale switches stay idempotent
  const translated = translate(node._originalText);
  node._translated = translated;
  node._i18nApplied = translated;

  // Only update if different to avoid unnecessary DOM mutations
  if (translated !== node.nodeValue) {
    node.nodeValue = translated;
  }
}

// Process all text nodes in element
function processElement(element) {
  if (!element) return;
  
  const walker = document.createTreeWalker(
    element,
    NodeFilter.SHOW_TEXT,
    null
  );
  
  let node;
  const nodesToProcess = [];
  
  // Collect all nodes first to avoid live collection issues
  while ((node = walker.nextNode())) {
    nodesToProcess.push(node);
  }
  
  // Process collected nodes
  nodesToProcess.forEach(processTextNode);

  // Tooltip attributes follow the same dictionary (exact-match, idempotent:
  // already-translated values miss the English key and are left untouched)
  processElementTitles(element);
  processElementPlaceholders(element);
  processElementAriaLabels(element);
}

// Translate title attributes (tooltips). Mirrors processTextNode's contract.
function processTitle(element) {
  if (!element?.getAttribute) return;
  if (element.closest?.("[data-i18n-skip]")) return;
  const current = element.getAttribute("title");
  if (!current) return;
  const translated = translate(current);
  if (translated === current) return;
  element.setAttribute("title", translated);
}

function processElementTitles(element) {
  if (!element || element.nodeType !== Node.ELEMENT_NODE) return;
  processTitle(element);
  element.querySelectorAll?.("[title]").forEach(processTitle);
}

/**
 * 翻译元素上的 placeholder 属性
 * @param {Element} element 目标 DOM 节点
 */
function processPlaceholder(element) {
  if (!element?.getAttribute) return;
  if (element.closest?.("[data-i18n-skip]")) return;
  const current = element.getAttribute("placeholder");
  if (!current) return;
  if (element._i18nOrigPlaceholder === undefined) {
    element._i18nOrigPlaceholder = current;
  }
  const orig = element._i18nOrigPlaceholder;
  const translated = translate(orig);
  if (element.getAttribute("placeholder") !== translated) {
    element.setAttribute("placeholder", translated);
  }
}

/**
 * 遍历并翻译元素内的所有 input 与 textarea 的 placeholder 属性
 * @param {Element} element 根容器节点
 */
function processElementPlaceholders(element) {
  if (!element || element.nodeType !== Node.ELEMENT_NODE) return;
  processPlaceholder(element);
  element.querySelectorAll?.("input[placeholder], textarea[placeholder]").forEach(processPlaceholder);
}

/**
 * 翻译元素上的 aria-label 属性
 * @param {Element} element 目标 DOM 节点
 */
function processAriaLabel(element) {
  if (!element?.getAttribute) return;
  if (element.closest?.("[data-i18n-skip]")) return;
  const current = element.getAttribute("aria-label");
  if (!current) return;
  if (element._i18nOrigAriaLabel === undefined) {
    element._i18nOrigAriaLabel = current;
  }
  const orig = element._i18nOrigAriaLabel;
  const translated = translate(orig);
  if (element.getAttribute("aria-label") !== translated) {
    element.setAttribute("aria-label", translated);
  }
}

/**
 * 遍历并翻译元素内的所有带 aria-label 的属性节点
 * @param {Element} element 根容器节点
 */
function processElementAriaLabels(element) {
  if (!element || element.nodeType !== Node.ELEMENT_NODE) return;
  processAriaLabel(element);
  element.querySelectorAll?.("[aria-label]").forEach(processAriaLabel);
}

// Initialize runtime i18n
export async function initRuntimeI18n() {
  if (typeof window === "undefined") return;
  
  currentLocale = getLocaleFromCookie();
  applyDocumentLang();
  await loadTranslations(currentLocale);

  // 挂钩原生 alert 与 confirm，使其弹窗提示文本自动翻译
  if (!window.__i18n_dialog_patched) {
    window.__i18n_dialog_patched = true;
    const origAlert = window.alert;
    if (typeof origAlert === "function") {
      window.alert = function (message) {
        return origAlert.call(this, typeof message === "string" ? translate(message) : message);
      };
    }
    const origConfirm = window.confirm;
    if (typeof origConfirm === "function") {
      window.confirm = function (message) {
        return origConfirm.call(this, typeof message === "string" ? translate(message) : message);
      };
    }
    const origPrompt = window.prompt;
    if (typeof origPrompt === "function") {
      window.prompt = function (message, defaultText) {
        return origPrompt.call(
          this,
          typeof message === "string" ? translate(message) : message,
          defaultText,
        );
      };
    }
  }
  
  // Process existing DOM
  processElement(document.body);
  
  // Watch for new nodes AND in-place text rewrites. React reuses text nodes on
  // re-render (only nodeValue changes → a characterData mutation with no
  // childList event), so observing childList alone leaves later-updated labels
  // untranslated.
  const observer = new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      // React re-renders reset title / placeholder attributes — re-translate on change
      if (mutation.type === "attributes") {
        if (mutation.attributeName === "title") {
          processTitle(mutation.target);
        } else if (mutation.attributeName === "placeholder") {
          processPlaceholder(mutation.target);
        } else if (mutation.attributeName === "aria-label") {
          processAriaLabel(mutation.target);
        }
        return;
      }
      // React re-renders mutate text node values in place — re-translate on characterData change
      if (mutation.type === "characterData") {
        const node = mutation.target;
        // Skip if this change was made by our own translation to avoid infinite loops
        if ((node as any)._translated === node.nodeValue || (node as any)._i18nApplied === node.nodeValue) return;
        processTextNode(node);
        return;
      }
      mutation.addedNodes.forEach((node) => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          processElement(node);
        } else if (node.nodeType === Node.TEXT_NODE) {
          processTextNode(node);
        }
      });
    });
  });
  
  observer.observe(document.body, {
    childList: true,
    subtree: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["title", "placeholder", "aria-label"],
  });
}

// Reload translations when locale changes
export async function reloadTranslations() {
  currentLocale = getLocaleFromCookie();
  applyDocumentLang();
  await loadTranslations(currentLocale);
  
  // Notify all registered callbacks
  reloadCallbacks.forEach(callback => callback());
  
  // Re-process entire DOM (will use stored original text)
  processElement(document.body);
}
