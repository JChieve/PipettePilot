import { BorderBeam } from "border-beam";
import { BotAvatar } from "bot-avatars";
import {
  type FormEvent,
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
} from "react";
import { ThinkingOrb, type OrbState } from "thinking-orbs";
import type { AgentSettings } from "../../src/types/agent-config";
import { ConfigModal } from "./components/ConfigModal";
import { PlanDrawer } from "./components/PlanDrawer";
import { ToastProvider, useToast } from "./components/Toasts";
import { api, renderMarkdown } from "./lib/api";
import {
  type AgentInfo,
  type ChatMsg,
  type ConversationSession,
  type ExperimentPlanRecord,
  initialState,
  reducer,
  type StoredToolCall,
} from "./lib/store";
import { usePipetteSocket } from "./lib/usePipetteSocket";

const NARROW_LAYOUT = "(max-width: 1000px)";

const STARTERS = [
  {
    label: "TDN 四链复溶组装与 native PAGE",
    prompt: "帮我生成 DNA 四面体 TDN 四链复溶、50 μM 工作液稀释、20 μL 直接组装与 8% native PAGE 验证的分页实验计划",
  },
  { label: "HEK293T 6孔板细胞传代", prompt: "帮我设计 HEK293T 6孔板细胞传代的分页实验计划，留 10% 余量" },
  {
    label: "一抗 1:1000 免疫染色 (3×3)",
    prompt: "免疫荧光染色，6孔板，3处理组×3复孔，一抗 1:1000 稀释，每孔 500 μL，留 10% 余量，生成实验计划",
  },
  { label: "20 μL PCR 体系 (12管)", prompt: "配制 20 μL PCR 体系，12 管，留 10% 余量，生成分页实验计划" },
  { label: "Western Blot 裂解制样", prompt: "Western Blot RIPA 裂解制样，8 个样品，每样 100 μL，留 10% 余量，生成实验计划" },
];

const TOOL_LABELS: Record<string, string> = {
  calculate_oligo_resuspension: "干粉复溶换算",
  calculate_reagent_mix: "体系换算",
  calculate_dilution: "稀释换算",
  calculate_molarity_recipe: "称量换算",
  calculate_centrifuge_rcf: "离心力换算",
  save_experiment_plan: "生成分页实验计划",
  update_plan_module: "修改计划单页",
  get_current_plan: "读取实验计划",
};

function orbStateFor(msg: ChatMsg): OrbState {
  const running = msg.tools.find((t) => t.status === "running");
  if (running) {
    if (running.name.startsWith("calculate")) return "solving";
    if (running.name.includes("plan")) return "shaping";
    return "working";
  }
  return msg.text ? "composing" : "working";
}

function ToolGroup({ tools, streaming }: { tools: StoredToolCall[]; streaming: boolean }) {
  if (tools.length === 0 && !streaming) return null;
  const active = tools.find((t) => t.status === "running");
  const summaryText = active
    ? `正在执行：${TOOL_LABELS[active.name] || active.name}…`
    : streaming
      ? "正在思考…"
      : `已调用 ${tools.length} 个工具 · ${tools.map((t) => TOOL_LABELS[t.name] || t.name).join(" / ")}`;

  if (tools.length === 0) {
    return (
      <div className="thought-pill">
        <ThinkingOrb state="working" size={20} theme="dark" />
        <span>{summaryText}</span>
      </div>
    );
  }

  return (
    <details className="tool-disclosure">
      <summary className="thought-pill clickable">
        {streaming ? (
          <ThinkingOrb state={active ? "solving" : "composing"} size={20} theme="dark" />
        ) : (
          <span className="tool-check">✓</span>
        )}
        <span className="thought-summary">{summaryText}</span>
        <span className="chev">▾</span>
      </summary>
      <div className="tool-list">
        {tools.map((t) => (
          <div key={t.id} className="tool-item">
            <div className="tool-item-head">
              <span>{TOOL_LABELS[t.name] || t.name}</span>
              <code>{t.name}</code>
            </div>
            <pre>{JSON.stringify(t.args, null, 2)}</pre>
            {t.result !== undefined && <pre className="tool-out">{JSON.stringify(t.result, null, 2)}</pre>}
          </div>
        ))}
      </div>
    </details>
  );
}

function Composer({
  value,
  busy,
  agent,
  switchingModel,
  placeholder,
  onChange,
  onSubmit,
  onModelChange,
  onOpenSettings,
}: {
  value: string;
  busy: boolean;
  agent: AgentInfo | null;
  switchingModel: boolean;
  placeholder: string;
  onChange: (v: string) => void;
  onSubmit: () => void;
  onModelChange: (model: string) => void;
  onOpenSettings: (event: MouseEvent<HTMLButtonElement>) => void;
}) {
  const [focused, setFocused] = useState(false);
  const hintId = useId();
  const model = agent?.modelId ?? agent?.model ?? "";
  const models = agent?.models?.includes(model) ? agent.models : [model, ...(agent?.models ?? [])];
  const canSend = !busy && !switchingModel && Boolean(value.trim());

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (e.nativeEvent.isComposing || e.nativeEvent.keyCode === 229) return;
      if (canSend) e.currentTarget.form?.requestSubmit();
    }
  };

  return (
    <form
      className="composer-form"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        if (canSend) onSubmit();
      }}
    >
      <BorderBeam size="line" colorVariant="ocean" theme="dark" active={focused || busy} strength={0.55}>
        <div className="composer-box">
          <textarea
            rows={2}
            value={value}
            placeholder={placeholder}
            aria-label="消息"
            aria-describedby={hintId}
            onChange={(e) => onChange(e.target.value)}
            onKeyDown={onKeyDown}
            onFocus={() => setFocused(true)}
            onBlur={() => setFocused(false)}
          />
          <div className="composer-actions">
            <div className="composer-model-controls">
              {agent?.effectiveMode === "llm" ? (
                <>
                  <select className="composer-model" aria-label="聊天模型" value={model}
                    disabled={busy || switchingModel} onChange={(event) => onModelChange(event.target.value)}>
                    {models.map((id) => <option key={id} value={id}>{id}</option>)}
                  </select>
                  <button type="button" className="icon-btn composer-settings" onClick={onOpenSettings}
                    aria-label="模型设置" aria-haspopup="dialog" title="模型设置">⚙</button>
                </>
              ) : (
                <button type="button" className="ghost-btn composer-settings" onClick={onOpenSettings} aria-haspopup="dialog">
                  {agent ? "离线 Mock · 模型设置" : "模型设置"}
                </button>
              )}
              <span className="composer-model-status" role="status">{switchingModel ? "正在切换模型…" : ""}</span>
            </div>
            <div className="composer-send-controls">
              <span className="composer-hint" id={hintId}>Enter 发送 · Shift+Enter 换行</span>
              <button type="submit" className="send-circle" disabled={!canSend} aria-label="发送">
                {busy ? <ThinkingOrb state="working" size={20} theme="dark" /> : "↑"}
              </button>
            </div>
          </div>
        </div>
      </BorderBeam>
    </form>
  );
}

function Workspace() {
  const [state, dispatch] = useReducer(reducer, initialState);
  const [input, setInput] = useState("");
  const [sidebarOpen, setSidebarOpen] = useState(() => !window.matchMedia(NARROW_LAYOUT).matches);
  const [showConfig, setShowConfig] = useState(false);
  const [sending, setSending] = useState(false);
  const [switchingModel, setSwitchingModel] = useState(false);
  const feedRef = useRef<HTMLDivElement>(null);
  const sidebarRef = useRef<HTMLElement>(null);
  const sidebarOpenButton = useRef<HTMLButtonElement>(null);
  const sidebarCloseButton = useRef<HTMLButtonElement>(null);
  const drawerCloseButton = useRef<HTMLButtonElement>(null);
  const sidebarFocusTarget = useRef<"sidebar" | "stage" | "plan" | null>(null);
  const toast = useToast();
  usePipetteSocket(dispatch);

  const busy = sending || state.messages.some((m) => m.streaming);
  const isEmpty = state.messages.length === 0;

  useEffect(() => {
    const media = window.matchMedia(NARROW_LAYOUT);
    const resize = (event: MediaQueryListEvent) => setSidebarOpen(!event.matches);
    media.addEventListener("change", resize);
    return () => media.removeEventListener("change", resize);
  }, []);

  useLayoutEffect(() => {
    const targets = { sidebar: sidebarCloseButton, stage: sidebarOpenButton, plan: drawerCloseButton };
    const target = sidebarFocusTarget.current;
    sidebarFocusTarget.current = null;
    if (target) targets[target].current?.focus();
  }, [sidebarOpen]);

  const toggleSidebar = (open: boolean) => {
    sidebarFocusTarget.current = open ? "sidebar" : "stage";
    setSidebarOpen(open);
  };

  const closeNarrowSidebar = (target: "stage" | "plan" = "stage") => {
    if (!window.matchMedia(NARROW_LAYOUT).matches || sidebarRef.current?.hidden !== false) return;
    sidebarFocusTarget.current = target;
    setSidebarOpen(false);
  };

  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [state.messages]);

  const sendMessage = useCallback(
    async (raw: string) => {
      const text = raw.trim();
      if (!text || busy || switchingModel) return;
      setSending(true);
      setInput("");
      dispatch({ type: "userMsg", text });
      try {
        const res = await api<{
          session: ConversationSession;
          sessions: ConversationSession[];
          activePlan: ExperimentPlanRecord | null;
          plans: ExperimentPlanRecord[];
          errorMessage?: string;
        }>("/api/chat", {
          message: text,
          session_id: state.activeSessionId || undefined,
        });
        dispatch({
          type: "syncAfterChat",
          session: res.session,
          sessions: res.sessions,
          activePlan: res.activePlan,
          plans: res.plans,
        });
        if (res.errorMessage) toast(`模型返回错误：${res.errorMessage}`, "error");
      } catch (err) {
        dispatch({ type: "assistantError", text: (err as Error).message });
        toast((err as Error).message, "error");
      } finally {
        setSending(false);
      }
    },
    [busy, switchingModel, state.activeSessionId, toast],
  );

  const startNewChat = async () => {
    try {
      const res = await api<{ session: ConversationSession; sessions: ConversationSession[] }>("/api/sessions", {});
      dispatch({ type: "newChat", session: res.session, sessions: res.sessions });
      closeNarrowSidebar();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const selectSession = async (sessionId: string) => {
    try {
      const res = await api<{ session: ConversationSession; activePlan: ExperimentPlanRecord | null }>(
        `/api/sessions/${encodeURIComponent(sessionId)}/select`,
        {},
      );
      dispatch({ type: "selectSession", session: res.session, activePlan: res.activePlan });
      closeNarrowSidebar();
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const deleteSession = async (sessionId: string) => {
    try {
      const res = await api<{ activeSession: ConversationSession | null; sessions: ConversationSession[] }>(
        `/api/sessions/${encodeURIComponent(sessionId)}`,
        undefined,
        "DELETE",
      );
      dispatch({ type: "sessions", sessions: res.sessions, activeSessionId: res.activeSession?.id || null });
      if (res.activeSession) {
        dispatch({ type: "selectSession", session: res.activeSession, activePlan: null });
      } else {
        dispatch({
          type: "newChat",
          session: { id: "", title: "新实验对话", created_at: "", updated_at: "", messages: [] },
          sessions: res.sessions,
        });
      }
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const openPlan = async (planId: string, fromSidebar = false) => {
    try {
      const res = await api<{ activePlan: ExperimentPlanRecord }>(`/api/plans/${encodeURIComponent(planId)}/select`, {});
      dispatch({ type: "plans", activePlan: res.activePlan, plans: state.plans, openDrawer: true });
      if (fromSidebar) closeNarrowSidebar("plan");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const deletePlan = async (planId: string) => {
    try {
      const res = await api<{ activePlan: ExperimentPlanRecord | null; plans: ExperimentPlanRecord[] }>(
        `/api/plans/${encodeURIComponent(planId)}`,
        undefined,
        "DELETE",
      );
      dispatch({
        type: "plans",
        activePlan: res.activePlan,
        plans: res.plans,
        openDrawer: res.activePlan ? state.drawerOpen : false,
      });
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  const openConfig = (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.focus();
    setShowConfig(true);
  };

  const applyConfig = async (cfg: AgentSettings) => {
    const res = await api<{ agent: AgentInfo }>("/api/config/agent", cfg);
    dispatch({ type: "agent", agent: res.agent });
    toast(`已切换至 ${res.agent.model}`, "success");
  };

  const switchModel = async (model: string) => {
    const agent = state.agent;
    if (!agent || busy || switchingModel || model === agent.modelId) return;
    setSwitchingModel(true);
    try {
      const result = await api<{ agent: AgentInfo }>("/api/config/agent/model", {
        model, baseUrl: agent.baseUrl, apiFormat: agent.apiFormat,
      });
      dispatch({ type: "agent", agent: result.agent });
      toast(`已切换至 ${result.agent.model}`, "success");
    } catch (err) {
      toast((err as Error).message, "error");
    } finally {
      setSwitchingModel(false);
    }
  };

  return (
    <div className="shell">
      {/* 左侧边栏：历史对话 + 实验计划 */}
      <aside ref={sidebarRef} id="workspace-sidebar" className="sidebar no-print" aria-label="历史对话与计划" hidden={!sidebarOpen}>
        <div className="sidebar-top">
          <span className="brand-name">PipettePilot</span>
          <button ref={sidebarCloseButton} className="icon-btn" onClick={() => toggleSidebar(false)} title="收起侧边栏" aria-label="收起侧边栏">
            ◧
          </button>
        </div>

        <button className="new-chat-btn" onClick={startNewChat}>
          <span>＋</span> 新建实验对话
        </button>

        <div className="sidebar-scroll">
          <div className="sidebar-group">
            <div className="sidebar-label">历史对话</div>
            {state.sessions.length === 0 ? (
              <div className="sidebar-empty">发送消息后自动保存</div>
            ) : (
              <div className="nav-list">
                {state.sessions.map((s) => {
                  const active = state.activeSessionId === s.id;
                  return (
                    <div key={s.id} className={`nav-item ${active ? "active" : ""}`}>
                      <button className="nav-item-main" onClick={() => selectSession(s.id)} title={s.title}>
                        <span className="nav-item-title">{s.title}</span>
                        {s.messages.length > 0 && <span className="nav-item-meta">{Math.ceil(s.messages.length / 2)}</span>}
                      </button>
                      <button className="nav-del" title="删除对话" onClick={() => deleteSession(s.id)}>
                        ✕
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {state.plans.length > 0 && (
            <div className="sidebar-group">
              <div className="sidebar-label">实验计划手册</div>
              <div className="nav-list">
                {state.plans.map((p) => {
                  const active = state.activePlan?.plan.plan_id === p.plan.plan_id && state.drawerOpen;
                  return (
                    <div key={p.plan.plan_id} className={`nav-item ${active ? "active" : ""}`}>
                      <button className="nav-item-main" onClick={() => openPlan(p.plan.plan_id, true)} title={p.plan.title}>
                        <span className={`pill-dot ${p.status === "approved" ? "ok" : "warn"}`} />
                        <span className="nav-item-title">{p.plan.title}</span>
                        <span className="nav-item-meta">{p.plan.modules.length}页</span>
                      </button>
                      <button className="nav-del" title="删除计划" onClick={() => deletePlan(p.plan.plan_id)}>
                        ✕
                      </button>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <div className="sidebar-footer">
          <button className="model-trigger" onClick={openConfig} aria-label="模型设置" aria-haspopup="dialog">
            <span className={`conn-dot ${state.connected ? "on" : ""}`} />
            <div className="model-trigger-text">
              <div className="model-trigger-name">{state.agent?.model || "连接中…"}</div>
              <div className="model-trigger-sub">
                {state.agent?.effectiveMode === "llm" ? "模型设置" : "离线引擎 · 模型设置"}
              </div>
            </div>
            <span className="gear-icon">⚙</span>
          </button>
        </div>
      </aside>

      {/* 中间主对话舞台 */}
      <main className="stage no-print">
        <header className="stage-header">
          <div className="stage-header-left">
            {!sidebarOpen && (
              <button
                ref={sidebarOpenButton}
                className="icon-btn"
                onClick={() => toggleSidebar(true)}
                title="展开侧边栏"
                aria-label="展开侧边栏"
                aria-expanded={sidebarOpen}
                aria-controls="workspace-sidebar"
              >
                ◧
              </button>
            )}
          </div>

          <div className="stage-header-right">
            {state.activePlan && !state.drawerOpen && (
              <button className="artifact-toggle" onClick={() => dispatch({ type: "setDrawer", open: true })}>
                <span className={`pill-dot ${state.activePlan.status === "approved" ? "ok" : "warn"}`} />
                查看实验计划 · {state.activePlan.plan.modules.length} 页
              </button>
            )}
          </div>
        </header>

        {isEmpty ? (
          <div className="welcome">
            <div className="welcome-inner">
              <div className="welcome-avatar">
                <BotAvatar type="droid" size={56} state={state.connected ? "default" : "sleeping"} face="mouth" glasses="round" theme="dark" />
              </div>
              <h1 className="welcome-title">今天做什么湿实验？</h1>
              <p className="welcome-sub">描述实验目标、物料与样品规模，生成可打印、逐页勾选的标准 A4 实验计划手册。</p>

              <Composer
                value={input}
                busy={busy}
                agent={state.agent}
                switchingModel={switchingModel}
                placeholder="例如：帮我生成 TDN 四链复溶、50 μM 工作液配制与 8% native PAGE 验证实验计划…"
                onChange={setInput}
                onSubmit={() => sendMessage(input)}
                onModelChange={switchModel}
                onOpenSettings={openConfig}
              />

              <div className="starter-grid">
                {STARTERS.map((s) => (
                  <button key={s.label} className="starter-chip" onClick={() => sendMessage(s.prompt)}>
                    {s.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="feed" ref={feedRef}>
              <div className="feed-inner">
                {state.messages.map((m) =>
                  m.role === "user" ? (
                    <div key={m.id} className="turn-user">
                      <div className="user-bubble">{m.text}</div>
                    </div>
                  ) : (
                    <div key={m.id} className="turn-assistant">
                      <div className="assistant-avatar">
                        {m.streaming ? (
                          <ThinkingOrb state={orbStateFor(m)} size={20} theme="dark" />
                        ) : (
                          <BotAvatar type="droid" size={26} state="default" paused interactive={false} theme="dark" />
                        )}
                      </div>
                      <div className="assistant-content">
                        <ToolGroup tools={m.tools} streaming={m.streaming} />
                        {m.text && <div className="prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(m.text) }} />}
                        {m.planId && (
                          <button className="artifact-card" onClick={() => openPlan(m.planId!)}>
                            <div className="artifact-card-icon">📑</div>
                            <div className="artifact-card-meta">
                              <div className="artifact-card-title">{m.planTitle || m.planId}</div>
                              <div className="artifact-card-sub">
                                A4 分页实验计划 · {m.planPages ?? 0} 页 · 点击预览、勾选或打印 PDF
                              </div>
                            </div>
                            <span className="artifact-card-arrow">→</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ),
                )}
              </div>
            </div>

            <div className="composer-dock">
              <div className="composer-dock-inner">
                <Composer
                  value={input}
                  busy={busy}
                  agent={state.agent}
                  switchingModel={switchingModel}
                  placeholder="继续追问、调整某一页配方（如“修改第 02 页”），或咨询实验排障…"
                  onChange={setInput}
                  onSubmit={() => sendMessage(input)}
                  onModelChange={switchModel}
                  onOpenSettings={openConfig}
                />
                <div className="footnote">对话自动保存在左侧历史记录中；关键体积与浓度请在实验前人工复核。</div>
              </div>
            </div>
          </>
        )}
      </main>

      {/* 右侧 A4 实验计划手册抽屉 */}
      {state.drawerOpen && state.activePlan && (
        <PlanDrawer
          record={state.activePlan}
          deviceStatus={state.deviceStatus}
          closeButtonRef={drawerCloseButton}
          tab={state.drawerTab}
          wide={state.drawerWide}
          onTab={(t) => dispatch({ type: "setDrawer", open: true, tab: t })}
          onToggleWide={() => dispatch({ type: "setDrawer", open: true, wide: !state.drawerWide })}
          onClose={() => dispatch({ type: "setDrawer", open: false })}
        />
      )}

      {showConfig && <ConfigModal agent={state.agent} onClose={() => setShowConfig(false)} onApply={applyConfig} />}
    </div>
  );
}

export function App() {
  return (
    <ToastProvider>
      <Workspace />
    </ToastProvider>
  );
}
