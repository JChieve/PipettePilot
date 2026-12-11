import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import type { ApiFormat } from "../types/agent-config.js";
import {
  type ConversationSession,
  type ExperimentPlan,
  type ExperimentPlanRecord,
  normalizeExperimentPlan,
  type StoredChatMessage,
  validateExperimentPlan,
} from "../types/plan.js";
import {
  type ElnRecord,
  type ExecutionEvent,
  normalizeProtocol,
  type Protocol,
  type ProtocolDraftRecord,
  validateProtocol,
} from "../types/protocol.js";

export interface SavedAgentConfig {
  mode?: "auto" | "llm" | "mock";
  baseUrl?: string;
  apiFormat?: ApiFormat;
  apiKey?: string;
  model?: string;
  models?: string[];
  provider?: string;
}

export class SessionStore extends EventEmitter {
  private readonly sessions = new Map<string, ConversationSession>();
  private readonly plans = new Map<string, ExperimentPlanRecord>();
  private activeSessionId: string | null = null;
  private activePlanId: string | null = null;

  // 兼容旧版 Protocol/ESP32 结构（保留给后续硬件阶段）
  private readonly drafts = new Map<string, ProtocolDraftRecord>();
  private readonly eventsByProtocol = new Map<string, ExecutionEvent[]>();
  private readonly elnByProtocol = new Map<string, ElnRecord>();
  private activeProtocolId: string | null = null;

  private readonly dataDir: string;

  constructor(dataDir = path.resolve(process.cwd(), "data")) {
    super();
    this.dataDir = dataDir;
    this.loadFromDisk();
  }

  // ==================== 对话会话持久化 ====================

  createSession(title = "新实验对话"): ConversationSession {
    const now = new Date().toISOString();
    const session: ConversationSession = {
      id: `chat_${randomUUID().slice(0, 8)}`,
      title,
      created_at: now,
      updated_at: now,
      messages: [],
    };
    this.sessions.set(session.id, session);
    this.activeSessionId = session.id;
    this.persistSessions();
    this.emit("sessions_updated", this.listSessions());
    return session;
  }

  getSession(sessionId: string): ConversationSession | undefined {
    return this.sessions.get(sessionId);
  }

  getActiveSession(): ConversationSession | undefined {
    if (!this.activeSessionId) return undefined;
    return this.sessions.get(this.activeSessionId);
  }

  ensureActiveSession(sessionId?: string): ConversationSession {
    if (sessionId && this.sessions.has(sessionId)) {
      this.activeSessionId = sessionId;
      return this.sessions.get(sessionId)!;
    }
    if (this.activeSessionId && this.sessions.has(this.activeSessionId)) {
      return this.sessions.get(this.activeSessionId)!;
    }
    return this.createSession();
  }

  setActiveSession(sessionId: string): ConversationSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`未找到对话: ${sessionId}`);
    this.activeSessionId = sessionId;
    if (session.active_plan_id && this.plans.has(session.active_plan_id)) {
      this.activePlanId = session.active_plan_id;
    }
    return session;
  }

  appendMessage(sessionId: string, message: StoredChatMessage): ConversationSession {
    const session = this.sessions.get(sessionId);
    if (!session) throw new Error(`未找到对话: ${sessionId}`);

    session.messages.push(message);
    session.updated_at = new Date().toISOString();

    // 首条用户消息自动作为侧边栏会话标题
    if (
      message.role === "user" &&
      (session.title === "新实验对话" || session.messages.filter((m) => m.role === "user").length === 1)
    ) {
      const clean = message.text.replace(/\s+/g, " ").trim();
      session.title = clean.length > 24 ? `${clean.slice(0, 24)}…` : clean;
    }

    if (message.plan_id) {
      session.active_plan_id = message.plan_id;
    }

    this.persistSessions();
    this.emit("sessions_updated", this.listSessions());
    return session;
  }

  deleteSession(sessionId: string): boolean {
    const existed = this.sessions.delete(sessionId);
    if (this.activeSessionId === sessionId) {
      const next = this.listSessions()[0];
      this.activeSessionId = next ? next.id : null;
    }
    this.persistSessions();
    this.emit("sessions_updated", this.listSessions());
    return existed;
  }

  listSessions(): ConversationSession[] {
    return [...this.sessions.values()].sort(
      (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
    );
  }

  // ==================== 多页 SOP 实验计划 ====================

  savePlan(rawPlan: ExperimentPlan, sessionId?: string): ExperimentPlanRecord {
    const plan = normalizeExperimentPlan(rawPlan);
    const validation = validateExperimentPlan(plan);
    const targetSessionId = sessionId || this.activeSessionId || undefined;
    const record: ExperimentPlanRecord = {
      plan,
      status: "draft",
      validation,
      updated_at: new Date().toISOString(),
      session_id: targetSessionId,
    };
    this.plans.set(plan.plan_id, record);
    this.activePlanId = plan.plan_id;

    if (targetSessionId && this.sessions.has(targetSessionId)) {
      const sess = this.sessions.get(targetSessionId)!;
      sess.active_plan_id = plan.plan_id;
      sess.updated_at = record.updated_at;
      this.persistSessions();
    }

    this.persistPlans();
    this.emit("plan_updated", record);
    return record;
  }

  updatePlan(planId: string, rawPlan: ExperimentPlan): ExperimentPlanRecord {
    const existing = this.plans.get(planId);
    if (!existing) throw new Error(`未找到实验计划: ${planId}`);
    const plan = normalizeExperimentPlan({ ...rawPlan, plan_id: planId });
    const validation = validateExperimentPlan(plan);
    const updated: ExperimentPlanRecord = {
      ...existing,
      plan,
      status: "draft",
      validation,
      updated_at: new Date().toISOString(),
    };
    this.plans.set(planId, updated);
    this.activePlanId = planId;
    this.persistPlans();
    this.emit("plan_updated", updated);
    return updated;
  }

  toggleChecklistItem(planId: string, moduleCode: string, seq: number, checked: boolean): ExperimentPlanRecord {
    const existing = this.plans.get(planId);
    if (!existing) throw new Error(`未找到实验计划: ${planId}`);
    const cloned = structuredClone(existing.plan);
    const mod = cloned.modules.find((m) => m.code === moduleCode);
    if (!mod) throw new Error(`未找到模块: ${moduleCode}`);
    const item = mod.checklist.find((c) => c.seq === seq);
    if (!item) throw new Error(`未找到操作项: ${seq}`);
    item.checked = checked;
    item.completed_at = checked ? new Date().toISOString() : undefined;
    const updated: ExperimentPlanRecord = {
      ...existing,
      plan: cloned,
      updated_at: new Date().toISOString(),
    };
    this.plans.set(planId, updated);
    this.persistPlans();
    this.emit("plan_updated", updated);
    return updated;
  }

  resetChecklist(planId: string): ExperimentPlanRecord {
    const existing = this.plans.get(planId);
    if (!existing) throw new Error(`未找到实验计划: ${planId}`);
    const cloned = structuredClone(existing.plan);
    for (const mod of cloned.modules) {
      for (const item of mod.checklist) {
        item.checked = false;
        delete item.completed_at;
      }
    }
    const updated: ExperimentPlanRecord = {
      ...existing,
      plan: cloned,
      updated_at: new Date().toISOString(),
    };
    this.plans.set(planId, updated);
    this.persistPlans();
    this.emit("plan_updated", updated);
    return updated;
  }

  approvePlan(planId: string, approvedBy = "实验员"): ExperimentPlanRecord {
    const existing = this.plans.get(planId);
    if (!existing) throw new Error(`未找到实验计划: ${planId}`);
    if (!existing.validation.valid) {
      throw new Error("实验计划存在校验错误，请修复后再确认");
    }
    const updated: ExperimentPlanRecord = {
      ...existing,
      status: "approved",
      approved_at: new Date().toISOString(),
      approved_by: approvedBy,
      updated_at: new Date().toISOString(),
    };
    this.plans.set(planId, updated);
    this.activePlanId = planId;
    this.persistPlans();
    this.emit("plan_updated", updated);
    return updated;
  }

  setActivePlan(planId: string): ExperimentPlanRecord {
    const existing = this.plans.get(planId);
    if (!existing) throw new Error(`未找到实验计划: ${planId}`);
    this.activePlanId = planId;
    this.emit("plan_updated", existing);
    return existing;
  }

  deletePlan(planId: string): boolean {
    const existed = this.plans.delete(planId);
    if (this.activePlanId === planId) {
      const next = this.listPlans()[0];
      this.activePlanId = next ? next.plan.plan_id : null;
    }
    this.persistPlans();
    return existed;
  }

  getPlan(planId: string): ExperimentPlanRecord | undefined {
    return this.plans.get(planId);
  }

  getActivePlan(): ExperimentPlanRecord | undefined {
    if (!this.activePlanId) return undefined;
    return this.plans.get(this.activePlanId);
  }

  listPlans(): ExperimentPlanRecord[] {
    return [...this.plans.values()].sort(
      (a, b) => new Date(b.updated_at).getTime() - new Date(a.updated_at).getTime(),
    );
  }

  // ==================== 模型配置持久化（避免重启丢配置） ====================

  saveAgentConfig(cfg: SavedAgentConfig): void {
    const target = path.join(this.dataDir, "agent-config.json");
    const temp = path.join(this.dataDir, `.agent-config-${randomUUID()}.tmp`);
    try {
      fs.mkdirSync(this.dataDir, { recursive: true });
      fs.writeFileSync(temp, JSON.stringify(cfg, null, 2), { encoding: "utf-8", mode: 0o600 });
      fs.renameSync(temp, target);
    } catch (error) {
      try { fs.rmSync(temp, { force: true }); } catch { /* Keep the original save error. */ }
      throw new Error("无法保存本地模型设置，请检查数据目录权限", { cause: error });
    }
  }

  loadAgentConfig(): SavedAgentConfig | null {
    try {
      const fullPath = path.join(this.dataDir, "agent-config.json");
      if (!fs.existsSync(fullPath)) return null;
      return JSON.parse(fs.readFileSync(fullPath, "utf-8")) as SavedAgentConfig;
    } catch {
      return null;
    }
  }

  // ==================== 旧版 Protocol 兼容层 ====================

  saveDraft(rawProtocol: Protocol): ProtocolDraftRecord {
    const protocol = normalizeProtocol(rawProtocol);
    const validation = validateProtocol(protocol);
    const record: ProtocolDraftRecord = {
      protocol,
      status: "draft",
      validation,
      updated_at: new Date().toISOString(),
    };
    this.drafts.set(protocol.protocol_id, record);
    this.activeProtocolId = protocol.protocol_id;
    this.emit("draft_updated", record);
    return record;
  }

  getDraft(protocolId: string): ProtocolDraftRecord | undefined {
    return this.drafts.get(protocolId);
  }

  getActiveDraft(): ProtocolDraftRecord | undefined {
    if (!this.activeProtocolId) return undefined;
    return this.drafts.get(this.activeProtocolId);
  }

  listDrafts(): ProtocolDraftRecord[] {
    return [...this.drafts.values()];
  }

  recordEvent(event: ExecutionEvent): ExecutionEvent {
    const list = this.eventsByProtocol.get(event.protocol_id) || [];
    list.push(event);
    this.eventsByProtocol.set(event.protocol_id, list);
    this.emit("event_recorded", event);
    return event;
  }

  getEvents(protocolId: string): ExecutionEvent[] {
    return [...(this.eventsByProtocol.get(protocolId) || [])];
  }

  clearEvents(protocolId: string): void {
    this.eventsByProtocol.set(protocolId, []);
  }

  markPushed(protocolId: string, targetDevice: string): ProtocolDraftRecord {
    const existing = this.drafts.get(protocolId);
    if (!existing) throw new Error(`未找到实验方案: ${protocolId}`);
    const updated: ProtocolDraftRecord = {
      ...existing,
      status: "pushed",
      pushed_at: new Date().toISOString(),
      target_device: targetDevice,
      updated_at: new Date().toISOString(),
    };
    this.drafts.set(protocolId, updated);
    return updated;
  }

  saveEln(record: ElnRecord): ElnRecord {
    this.elnByProtocol.set(record.protocol_id, record);
    return record;
  }

  // ==================== 磁盘读写 ====================

  private loadFromDisk(): void {
    try {
      const sessionsFile = path.join(this.dataDir, "sessions.json");
      if (fs.existsSync(sessionsFile)) {
        const arr = JSON.parse(fs.readFileSync(sessionsFile, "utf-8")) as ConversationSession[];
        if (Array.isArray(arr)) {
          for (const s of arr) {
            if (s && s.id) this.sessions.set(s.id, s);
          }
          const latest = this.listSessions()[0];
          if (latest) this.activeSessionId = latest.id;
        }
      }
    } catch {
      // 忽略损坏文件
    }

    try {
      const plansFile = path.join(this.dataDir, "plans.json");
      if (fs.existsSync(plansFile)) {
        const arr = JSON.parse(fs.readFileSync(plansFile, "utf-8")) as ExperimentPlanRecord[];
        if (Array.isArray(arr)) {
          for (const p of arr) {
            if (p && p.plan?.plan_id) this.plans.set(p.plan.plan_id, p);
          }
          const latest = this.listPlans()[0];
          if (latest) this.activePlanId = latest.plan.plan_id;
        }
      }
    } catch {
      // 忽略损坏文件
    }
  }

  private persistSessions(): void {
    this.persistJson("sessions.json", this.listSessions());
  }

  private persistPlans(): void {
    this.persistJson("plans.json", this.listPlans());
  }

  private persistJson(relativePath: string, data: unknown): void {
    try {
      const fullPath = path.join(this.dataDir, relativePath);
      fs.mkdirSync(path.dirname(fullPath), { recursive: true });
      fs.writeFileSync(fullPath, JSON.stringify(data, null, 2), "utf-8");
    } catch {
      // 内存态不受磁盘失败影响
    }
  }
}
