import { useEffect, useMemo, useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import "./provider-prototype.css";

type Variant = "a" | "b" | "c";
type Provider = { id: string; name: string; kind: string; connected: number; total: number; models: number; status: "healthy" | "warning" | "off"; color: string; initials: string };

const providers: Provider[] = [
  { id: "aihub", name: "AiHub", kind: "OpenAI 兼容", connected: 3, total: 3, models: 21, status: "healthy", color: "#e9f8f7", initials: "AI" },
  { id: "xingchi", name: "星驰 API", kind: "API 密钥", connected: 3, total: 3, models: 13, status: "healthy", color: "#fff1d7", initials: "星驰" },
  { id: "deepseek", name: "DeepSeek", kind: "API 密钥", connected: 2, total: 2, models: 8, status: "healthy", color: "#eaf0ff", initials: "DS" },
  { id: "openrouter", name: "OpenRouter", kind: "API 密钥", connected: 1, total: 1, models: 34, status: "warning", color: "#fff0e9", initials: "OR" },
  { id: "gemini", name: "Gemini", kind: "OAuth", connected: 0, total: 1, models: 12, status: "off", color: "#f2efff", initials: "✦" },
  { id: "ollama", name: "Ollama Cloud", kind: "API 密钥", connected: 1, total: 1, models: 6, status: "healthy", color: "#eef3ec", initials: "OL" },
  { id: "antdigital", name: "AntDigital", kind: "API 密钥", connected: 0, total: 1, models: 4, status: "off", color: "#f2f3f5", initials: "AD" },
  { id: "stepfun", name: "StepFun", kind: "API 密钥", connected: 1, total: 1, models: 5, status: "healthy", color: "#eef2ff", initials: "SF" },
];

const modelNames = ["xingchi/gpt-6.1", "xingchi/gpt-5.6", "xingchi/gpt-6", "xingchi/gpt-5.6-terra", "xingchi/gpt-5.6-luna", "xingchi/gpt-6.3-astra", "xingchi/gpt-6.2-sol", "xingchi/gpt-6-astra", "xingchi/gpt-6-luna", "xingchi/gpt-6-terra"];

function Icon({ children }: { children: string }) { return <span className="material-symbols-outlined pp-icon">{children}</span>; }

export default function ProviderPrototype({ detail = false }: { detail?: boolean }) {
  const [params, setParams] = useSearchParams();
  const location = useLocation();
  const navigate = useNavigate();
  const variant = (params.get("variant") || "a") as Variant;
  const [selectedId, setSelectedId] = useState(params.get("provider") || "aihub");
  const selected = providers.find((p) => p.id === selectedId) || providers[0];
  const [query, setQuery] = useState("");
  const [activeTab, setActiveTab] = useState<"connections" | "models" | "settings">("connections");
  const [enabled, setEnabled] = useState<Record<string, boolean>>(() => Object.fromEntries(providers.map((p) => [p.id, p.status !== "off"])));
  const filtered = useMemo(() => providers.filter((p) => `${p.name} ${p.kind}`.toLowerCase().includes(query.toLowerCase())), [query]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (["INPUT", "TEXTAREA"].includes((e.target as HTMLElement)?.tagName)) return;
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const keys: Variant[] = ["a", "b", "c"];
        const next = keys[(keys.indexOf(variant) + (e.key === "ArrowRight" ? 1 : 2)) % 3];
        setParams((old) => { old.set("prototype", "1"); old.set("variant", next); return old; }, { replace: true });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [variant, setParams]);

  const openDetail = (id: string) => {
    setSelectedId(id);
    navigate(`/dashboard/providers/${id}?prototype=1&variant=${variant}`);
  };
  const backToList = () => navigate(`/dashboard/providers?prototype=1&variant=${variant}`);

  return (
    <div className="pp-shell">
      <header className="pp-header">
        <div><div className="pp-eyebrow"><Icon>dns</Icon> 资源管理</div><h1>供应商</h1><p>统一管理模型、媒体与检索供应商</p></div>
        <div className="pp-head-actions"><div className="pp-search"><Icon>search</Icon><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索供应商、连接或模型" /></div><button className="pp-button pp-primary"><Icon>add</Icon> 添加供应商</button></div>
      </header>
      {!detail ? <>{variant === "a" && <VariantA providers={filtered} enabled={enabled} setEnabled={setEnabled} openDetail={openDetail} />}{variant === "b" && <VariantB providers={filtered} enabled={enabled} setEnabled={setEnabled} openDetail={openDetail} />}{variant === "c" && <VariantC providers={filtered} enabled={enabled} setEnabled={setEnabled} openDetail={openDetail} />}</> : <DetailView selected={selected} activeTab={activeTab} setActiveTab={setActiveTab} backToList={backToList} enabled={enabled} setEnabled={setEnabled} />}
      <PrototypeSwitcher variant={variant} setVariant={(next) => setParams((old) => { old.set("prototype", "1"); old.set("variant", next); return old; }, { replace: true })} />
      <div className="pp-prototype-note">Prototype · 仅用于供应商页面 UI/UX 评估</div>
    </div>
  );
}

function Summary() { return <div className="pp-summary"><div><span>已连接</span><strong>12 <small>/ 16</small></strong><em className="good">4 个供应商运行正常</em></div><div><span>可用模型</span><strong>103</strong><em>跨 8 个供应商</em></div><div><span>需要关注</span><strong className="warn-text">2</strong><em>连接异常或已停用</em></div><div><span>本周请求</span><strong>24.8k</strong><em>较上周 +18%</em></div></div> }

function VariantA({ providers, enabled, setEnabled, openDetail }: any) { return <main className="pp-main pp-faithful"><div className="pp-category-bar"><div className="pp-tabs category"><button className="active">通用</button><button>文本转图像</button><button>图像转文本</button><button>视频</button><button>文本转语音</button><button>语音转文本</button><button>音乐</button><button>嵌入</button><button>Web 搜索与抓取</button></div><select><option>全部状态</option><option>已连接</option><option>已停用</option></select></div><div className="pp-batch-row"><button><Icon>play_arrow</Icon> 测试所有 OAuth 连接</button><button><Icon>play_arrow</Icon> 测试所有免费连接</button><button><Icon>play_arrow</Icon> 测试所有 API 密钥连接</button><button className="pp-button pp-primary"><Icon>add</Icon> 添加供应商</button></div><div className="pp-list-meta"><strong>已配置供应商</strong><span>{providers.length} 个供应商 · {providers.reduce((n: number, p: Provider) => n + p.models, 0)} 个可用模型</span><div className="pp-list-sort"><button className="active">全部</button><button>已连接</button><button>已停用</button></div></div><section className="pp-grid">{providers.map((p: Provider) => <ProviderCard key={p.id} p={p} enabled={enabled[p.id]} setEnabled={setEnabled} openDetail={openDetail} />)}<button className="pp-add-card"><Icon>add_circle</Icon><strong>添加供应商</strong><span>连接新的模型服务</span></button></section></main> }

function ProviderCard({ p, enabled, setEnabled, openDetail }: any) { return <article className={`pp-card ${p.status === "off" ? "is-muted" : ""}`}><div className="pp-card-top"><div className="pp-avatar" style={{ background: p.color }}>{p.initials}</div><div className="pp-card-title"><h3>{p.name}</h3><span>{p.kind}</span></div><button className="pp-kebab"><Icon>more_horiz</Icon></button></div><div className="pp-card-stat"><span className={`pp-dot ${p.status}`}></span>{p.status === "healthy" ? "连接正常" : p.status === "warning" ? "部分异常" : "已停用"}<b>{p.connected}/{p.total}</b></div><div className="pp-card-bottom"><span>{p.models} 个模型</span><button className={`pp-switch ${enabled ? "on" : ""}`} onClick={() => setEnabled((s: any) => ({ ...s, [p.id]: !s[p.id] }))}><i /></button><button className="pp-link" onClick={() => openDetail(p.id)}>查看详情 <Icon>arrow_forward</Icon></button></div></article> }

function VariantB({ providers, enabled, setEnabled, openDetail }: any) { return <main className="pp-main"><div className="pp-command"><div><span className="pp-kicker">供应商控制台</span><h2>连接资产</h2><p>按健康度、认证方式与模型数量快速处理供应商。</p></div><div className="pp-command-metrics"><strong>8</strong><span>供应商</span><strong>16</strong><span>连接</span><strong>103</strong><span>模型</span></div></div><div className="pp-filter-row"><div className="pp-tabs compact"><button className="active">所有供应商</button><button>API 密钥</button><button>OAuth</button><button>免费连接</button></div><select><option>按健康度排序</option><option>按模型数量排序</option></select></div><div className="pp-table"><div className="pp-table-head"><span>供应商</span><span>认证方式</span><span>连接状态</span><span>模型</span><span>操作</span></div>{providers.map((p: Provider) => <div className="pp-table-row" key={p.id}><div className="pp-provider-cell"><div className="pp-avatar small" style={{ background: p.color }}>{p.initials}</div><div><strong>{p.name}</strong><small>最近同步 · 2 分钟前</small></div></div><span className="pp-method">{p.kind}</span><span><i className={`pp-dot ${p.status}`} />{p.status === "healthy" ? `${p.connected} 个正常` : p.status === "warning" ? "需检查" : "已停用"}</span><strong>{p.models}</strong><div className="pp-row-actions"><button className={`pp-switch ${enabled[p.id] ? "on" : ""}`} onClick={() => setEnabled((s: any) => ({ ...s, [p.id]: !s[p.id] }))}><i /></button><button className="pp-icon-button" onClick={() => openDetail(p.id)}><Icon>arrow_forward</Icon></button></div></div>)}</div></main> }

function VariantC({ providers, enabled, setEnabled, openDetail }: any) { const featured = providers[0] || providers[0]; return <main className="pp-main pp-overview"><div className="pp-overview-hero"><div><span className="pp-kicker">今天的路由健康度</span><h2>让每个请求都有可靠的去处</h2><p>集中查看供应商状态，优先处理异常连接，再扩充模型能力。</p><div className="pp-hero-actions"><button className="pp-button pp-primary"><Icon>add</Icon> 添加连接</button><button className="pp-button"><Icon>monitor_heart</Icon> 运行健康检查</button></div></div><div className="pp-ring"><strong>92</strong><span>健康度</span></div></div><div className="pp-section-heading"><div><span className="pp-kicker">优先关注</span><h2>供应商状态</h2></div><button className="pp-link">查看全部 <Icon>arrow_forward</Icon></button></div><div className="pp-focus-grid">{providers.slice(0, 4).map((p: Provider, i: number) => <article className="pp-focus" key={p.id}><div className="pp-focus-index">0{i + 1}</div><div className="pp-avatar small" style={{ background: p.color }}>{p.initials}</div><div className="pp-focus-main"><strong>{p.name}</strong><span>{p.models} 个可用模型 · {p.kind}</span><div className="pp-progress"><i style={{ width: `${p.status === "healthy" ? 92 : p.status === "warning" ? 58 : 18}%` }} /></div></div><button className="pp-icon-button" onClick={() => openDetail(p.id)}><Icon>arrow_forward</Icon></button></article>)}</div><div className="pp-section-heading"><div><span className="pp-kicker">全部资源</span><h2>快速管理</h2></div></div><div className="pp-mini-grid">{providers.slice(4).map((p: Provider) => <ProviderCard key={p.id} p={p} enabled={enabled[p.id]} setEnabled={setEnabled} openDetail={openDetail} />)}</div></main> }

function DetailView({ selected, activeTab, setActiveTab, backToList, enabled, setEnabled }: any) { return <main className="pp-main"><button className="pp-back" onClick={backToList}><Icon>arrow_back</Icon> 返回供应商</button><section className="pp-detail-hero"><div className="pp-avatar large" style={{ background: selected.color }}>{selected.initials}</div><div className="pp-detail-title"><div><h2>{selected.name}</h2><span className="pp-status-pill"><i className="pp-dot healthy" /> 已连接</span><span className="pp-badge">{selected.kind}</span></div><p>{selected.connected} 个连接 · {selected.models} 个可用模型 · 轮询策略已关闭</p></div><div className="pp-detail-actions"><button className="pp-button"><Icon>sync</Icon> 测试所有连接</button><button className="pp-button pp-primary"><Icon>add</Icon> 添加 API 密钥</button></div></section><div className="pp-detail-stats"><div><span>连接健康度</span><strong>{selected.connected}/{selected.total}</strong><em className="good">全部连接正常</em></div><div><span>已启用连接</span><strong>{selected.connected}</strong><em>停用连接不参与调度</em></div><div><span>可用模型</span><strong>{selected.models}</strong><em>全部模型已启用</em></div><div><span>轮询模式</span><strong>关闭</strong><em>连接调度策略</em></div></div><div className="pp-detail-tabs"><button className={activeTab === "connections" ? "active" : ""} onClick={() => setActiveTab("connections")}><Icon>key</Icon> 连接 <b>{selected.connected}</b></button><button className={activeTab === "models" ? "active" : ""} onClick={() => setActiveTab("models")}><Icon>layers</Icon> 可用模型 <b>{selected.models}</b></button><button className={activeTab === "settings" ? "active" : ""} onClick={() => setActiveTab("settings")}><Icon>tune</Icon> 设置</button></div>{activeTab === "connections" && <ConnectionsPanel selected={selected} enabled={enabled} setEnabled={setEnabled} />}{activeTab === "models" && <ModelsPanel />}{activeTab === "settings" && <SettingsPanel />}</main> }

function ConnectionsPanel({ selected, enabled, setEnabled }: any) { return <section className="pp-detail-panel"><div className="pp-panel-head"><div><h3>连接</h3><p>{selected.connected} 个凭据 · {selected.connected} 个已启用</p></div><button className="pp-button">应用代理池</button></div>{[1, 2, 3].map((n) => <div className="pp-connection" key={n}><div className="pp-connection-index">#{n}</div><div className="pp-avatar small" style={{ background: selected.color }}><Icon>key</Icon></div><div className="pp-connection-main"><strong>Key {n}</strong><span><b className="pp-chip green">活跃</b><b className="pp-chip">API 密钥</b></span><small>••••{n}df e <em>最近使用：今天 · 连续使用次数：1</em></small></div><span className="pp-error">Provider error</span><button className={`pp-switch ${enabled[selected.id] ? "on" : ""}`} onClick={() => setEnabled((s: any) => ({ ...s, [selected.id]: !s[selected.id] }))}><i /></button></div>)}</section> }
function ModelsPanel() { return <section className="pp-detail-panel"><div className="pp-panel-head"><div><h3>可用模型</h3><p>13 个模型已同步</p></div><div className="pp-panel-actions"><div className="pp-search compact"><Icon>search</Icon><input placeholder="搜索模型" /></div><button className="pp-button">拉取模型</button></div></div><div className="pp-model-grid">{modelNames.map((name) => <div className="pp-model" key={name}><div className="pp-model-icon"><Icon>smart_toy</Icon></div><div><strong>{name}</strong><span>{name.includes("5.6") ? "GPT-5.6 Sol" : "GPT-6 Astra"}</span><div><b>推理</b><b>视觉</b><b>1.1M</b><b>输出 128K</b></div></div></div>)}</div></section> }
function SettingsPanel() { return <div className="pp-settings-grid"><section className="pp-detail-panel"><div className="pp-panel-head"><div><h3>自动探测</h3><p>定期探测每个连接并降级失败者</p></div><span className="pp-badge">不可用</span></div><div className="pp-setting-row"><div><strong>定时</strong><span>此供应商缺少自动探测计划密钥，探测保持手动</span></div><button className="pp-button">前往连接</button></div></section><section className="pp-detail-panel"><div className="pp-panel-head"><div><h3>代理池</h3><p>将同一代理池应用到所有连接</p></div></div><div className="pp-setting-row"><div><strong>代理池</strong><span>现有连接保留各自的绑定</span></div><select><option>无</option></select></div><div className="pp-setting-row"><div><strong>应用到全部</strong><span>将所有连接重新绑定到所选代理池</span></div><button className="pp-button">应用</button></div></section><section className="pp-danger"><h3>危险操作区</h3><p>这些操作无法撤销</p><button>清除所有连接</button></section></div> }

function PrototypeSwitcher({ variant, setVariant }: { variant: Variant; setVariant: (v: Variant) => void }) { const labels = { a: "A · 运营总览", b: "B · 资产表格", c: "C · 路由工作台" }; const keys: Variant[] = ["a", "b", "c"]; const index = keys.indexOf(variant); return <div className="pp-switcher"><button onClick={() => setVariant(keys[(index + 2) % 3])}><Icon>chevron_left</Icon></button><span>{labels[variant]}</span><button onClick={() => setVariant(keys[(index + 1) % 3])}><Icon>chevron_right</Icon></button></div> }
