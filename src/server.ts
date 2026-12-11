import "dotenv/config";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express, { type Express, type Request } from "express";
import { WebSocket, WebSocketServer } from "ws";
import { isLoopbackHost } from "./agent/model-catalog.js";
import { PipettePilotAgent } from "./agent/pipette-agent.js";
import { type CompiledDeviceBundle, compilePlanForOled } from "./device/oled-renderer.js";
import { SessionStore } from "./store/session-store.js";
import type { AgentMode } from "./types/agent-config.js";
import {
  type ExperimentPlan,
  renderExperimentPlanMarkdown,
  type StoredChatMessage,
} from "./types/plan.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.resolve(__dirname, "..", "web", "dist");

function isLocalModelDiscovery(req: Request): boolean {
  const address = req.socket.remoteAddress?.replace(/^::ffff:/, "");
  if (!address || (address !== "::1" && !isLoopbackHost(address))) return false;
  try {
    const host = new URL(`http://${req.get("host") ?? ""}`);
    const origin = req.get("origin");
    return isLoopbackHost(host.hostname) && (!origin || new URL(origin).host === host.host);
  } catch {
    return false;
  }
}

export interface AppInstance {
  app: Express;
  server: http.Server;
  wss: WebSocketServer;
  store: SessionStore;
  agent: PipettePilotAgent;
  close: () => Promise<void>;
}

export function createPipettePilotApp(options?: {
  dataDir?: string;
  agentMode?: AgentMode;
}): AppInstance {
  const store = new SessionStore(options?.dataDir);
  const agent = new PipettePilotAgent(store, options?.agentMode ? { mode: options.agentMode } : undefined);

  // 如果磁盘里已有最近会话，启动时自动还原其上下文
  const latestSession = store.getActiveSession();
  if (latestSession && latestSession.messages.length > 0) {
    agent.restoreConversation(latestSession.messages);
  }

  const app = express();
  app.use(express.json({ limit: "4mb" }));
  app.use(express.static(PUBLIC_DIR));

  const server = http.createServer(app);
  const wss = new WebSocketServer({ server, path: "/ws" });

  const broadcast = (type: string, payload: unknown) => {
    const message = JSON.stringify({ type, payload, timestamp: new Date().toISOString() });
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(message);
      }
    }
  };

  agent.subscribe((event) => {
    if (event.type === "message_update" && event.assistantMessageEvent.type === "text_delta") {
      broadcast("agent_text_delta", { delta: event.assistantMessageEvent.delta });
    } else if (event.type === "tool_execution_start") {
      broadcast("agent_tool_start", {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        args: event.args,
      });
    } else if (event.type === "tool_execution_end") {
      broadcast("agent_tool_end", {
        toolCallId: event.toolCallId,
        toolName: event.toolName,
        isError: event.isError,
        result: event.result?.details ?? event.result,
      });
    } else if (event.type === "agent_start" || event.type === "agent_end") {
      broadcast(event.type, {});
    }
  });

  store.on("plan_updated", (activePlan) => {
    broadcast("plan_updated", { activePlan, plans: store.listPlans() });
  });
  store.on("sessions_updated", (sessions) => {
    broadcast("sessions_updated", {
      sessions,
      activeSessionId: store.getActiveSession()?.id || null,
    });
  });

  // 在线硬件设备状态（合宙 ESP32-C3 心跳上报与一键推送目标）
  interface LiveDeviceInfo {
    device_id: string;
    ip: string;
    rssi: number;
    plan_id: string;
    current_index: number;
    module_code: string;
    seq: number;
    last_seen: string;
    last_seen_ms: number;
  }
  let liveDevice: LiveDeviceInfo | null = null;
  let targetDevicePlanId: string | null = null;
  let devicePushSeq = 1;

  const getPublicDeviceStatus = () => {
    const now = Date.now();
    const online = Boolean(liveDevice && now - liveDevice.last_seen_ms < 15000);
    return {
      online,
      device_id: liveDevice?.device_id || null,
      ip: liveDevice?.ip || null,
      rssi: liveDevice?.rssi ?? null,
      plan_id: liveDevice?.plan_id || null,
      current_index: liveDevice?.current_index ?? null,
      module_code: liveDevice?.module_code || null,
      seq: liveDevice?.seq ?? null,
      last_seen: liveDevice?.last_seen || null,
      target_plan_id: targetDevicePlanId || store.getActivePlan()?.plan.plan_id || null,
      push_seq: devicePushSeq,
    };
  };

  wss.on("connection", (ws) => {
    ws.send(
      JSON.stringify({
        type: "init",
        payload: {
          agent: agent.getRuntimeInfo(),
          sessions: store.listSessions(),
          activeSession: store.getActiveSession() || null,
          activePlan: store.getActivePlan() || null,
          plans: store.listPlans(),
          deviceStatus: getPublicDeviceStatus(),
        },
        timestamp: new Date().toISOString(),
      }),
    );
  });

  // --- 状态与模型配置 ---

  app.get("/api/status", (_req, res) => {
    res.json({
      ok: true,
      agent: agent.getRuntimeInfo(),
      activeSessionId: store.getActiveSession()?.id || null,
      sessionCount: store.listSessions().length,
      activePlan: store.getActivePlan() || null,
      planCount: store.listPlans().length,
    });
  });

  app.post("/api/config/agent", (req, res) => {
    if (agent.isBusy) {
      res.status(409).json({ ok: false, error: "请等待当前回复完成后再切换模型" });
      return;
    }
    try {
      const { mode, baseUrl, apiKey, model, models, provider, apiFormat } = req.body || {};
      if ((mode !== undefined && mode !== "auto" && mode !== "mock" && mode !== "llm") ||
          (apiFormat !== undefined && apiFormat !== "openai" && apiFormat !== "anthropic") ||
          (baseUrl !== undefined && typeof baseUrl !== "string") ||
          (model !== undefined && (typeof model !== "string" || !model.trim())) ||
          (models !== undefined && !Array.isArray(models))) {
        res.status(400).json({ ok: false, error: "模型设置格式无效" });
        return;
      }
      const info = agent.updateRuntimeConfig({
        ...(mode !== undefined ? { mode } : {}),
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        ...(apiFormat !== undefined ? { apiFormat } : {}),
        ...(typeof apiKey === "string" ? { apiKey } : {}),
        ...(model !== undefined ? { model: model.trim() } : {}),
        ...(models !== undefined ? { models } : {}),
        ...(typeof provider === "string" && provider ? { provider } : {}),
      });
      broadcast("agent_config", info);
      res.json({ ok: true, agent: info });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/config/agent/models", async (req, res) => {
    if (!isLocalModelDiscovery(req) || !req.is("application/json")) {
      res.status(403).json({ ok: false, error: "请在本机打开 PipettePilot 获取模型列表" });
      return;
    }
    const { baseUrl, apiFormat, apiKey } = req.body || {};
    if (typeof baseUrl !== "string" || !baseUrl.trim() ||
        (apiFormat !== undefined && apiFormat !== "openai" && apiFormat !== "anthropic") ||
        (apiKey !== undefined && typeof apiKey !== "string")) {
      res.status(400).json({ ok: false, error: "请填写有效的 API 连接信息" });
      return;
    }
    try {
      const models = await agent.discoverModels({ baseUrl, apiFormat, apiKey });
      res.json({ ok: true, models });
    } catch (error) {
      res.status(400).json({ ok: false, error: error instanceof Error ? error.message : "获取模型失败" });
    }
  });

  app.post("/api/config/agent/model", (req, res) => {
    const { baseUrl, apiFormat, model } = req.body || {};
    const current = agent.getRuntimeInfo();
    if (agent.isBusy || baseUrl !== current.baseUrl || apiFormat !== current.apiFormat || current.effectiveMode !== "llm") {
      res.status(409).json({ ok: false, error: agent.isBusy ? "请等待当前回复完成后再切换模型" : "模型连接已更改，请重新选择" });
      return;
    }
    if (typeof model !== "string" || !current.models.includes(model)) {
      res.status(400).json({ ok: false, error: "请从已保存的模型列表中选择" });
      return;
    }
    try {
      const info = agent.updateRuntimeConfig({ model });
      broadcast("agent_config", info);
      res.json({ ok: true, agent: info });
    } catch (error) {
      res.status(500).json({ ok: false, error: error instanceof Error ? error.message : "切换模型失败" });
    }
  });

  // --- 对话会话（侧边栏持久化） ---

  app.get("/api/sessions", (_req, res) => {
    res.json({
      ok: true,
      sessions: store.listSessions(),
      activeSession: store.getActiveSession() || null,
    });
  });

  app.post("/api/sessions", (req, res) => {
    const title = typeof req.body?.title === "string" && req.body.title.trim() ? req.body.title.trim() : "新实验对话";
    const session = store.createSession(title);
    agent.reset();
    res.json({ ok: true, session, sessions: store.listSessions() });
  });

  app.post("/api/sessions/:id/select", (req, res) => {
    try {
      const session = store.setActiveSession(req.params.id);
      agent.restoreConversation(session.messages);
      const linkedPlan = session.active_plan_id ? store.getPlan(session.active_plan_id) || null : null;
      res.json({ ok: true, session, activePlan: linkedPlan });
    } catch (err) {
      res.status(404).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete("/api/sessions/:id", (req, res) => {
    store.deleteSession(req.params.id);
    const activeSession = store.getActiveSession() || null;
    if (activeSession) agent.restoreConversation(activeSession.messages);
    else agent.reset();
    res.json({ ok: true, activeSession, sessions: store.listSessions() });
  });

  app.post("/api/chat", async (req, res) => {
    try {
      const message = String(req.body?.message || "").trim();
      const requestedSessionId = typeof req.body?.session_id === "string" ? req.body.session_id : undefined;
      if (!message) {
        res.status(400).json({ ok: false, error: "message 不能为空" });
        return;
      }

      // 无论真实 API 还是 Mock，立即建立/锁定会话并持久化用户消息，确保侧边栏立刻出现
      const prevActiveId = store.getActiveSession()?.id;
      const session = store.ensureActiveSession(requestedSessionId);
      if (requestedSessionId && requestedSessionId !== prevActiveId) {
        agent.restoreConversation(session.messages);
      }

      const userMsg: StoredChatMessage = {
        id: `u_${randomUUID().slice(0, 8)}`,
        role: "user",
        text: message,
        tools: [],
        timestamp: new Date().toISOString(),
      };
      store.appendMessage(session.id, userMsg);

      const planBefore = store.getActivePlan()?.updated_at;
      const result = await agent.chat(message);
      const activePlan = store.getActivePlan() || null;
      const planChanged = Boolean(activePlan && activePlan.updated_at !== planBefore);

      const assistantMsg: StoredChatMessage = {
        id: `a_${randomUUID().slice(0, 8)}`,
        role: "assistant",
        text: result.errorMessage ? `> ⚠️ 模型返回错误：${result.errorMessage}` : result.reply,
        tools: result.toolCalls.map((t) => ({
          id: t.id,
          name: t.toolName,
          args: t.args,
          result: t.result,
          status: t.isError ? "error" : "done",
        })),
        timestamp: new Date().toISOString(),
        ...(planChanged && activePlan
          ? {
              plan_id: activePlan.plan.plan_id,
              plan_title: activePlan.plan.title,
              plan_pages: activePlan.plan.modules.length,
            }
          : {}),
      };
      const updatedSession = store.appendMessage(session.id, assistantMsg);

      res.json({
        ok: true,
        session: updatedSession,
        sessions: store.listSessions(),
        reply: result.reply,
        toolCalls: result.toolCalls,
        errorMessage: result.errorMessage,
        activePlan,
        plans: store.listPlans(),
        agent: agent.getRuntimeInfo(),
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/chat/reset", (_req, res) => {
    const session = store.createSession("新实验对话");
    agent.reset();
    res.json({ ok: true, session, sessions: store.listSessions() });
  });

  // --- 多页实验计划（SOP Booklet）---

  app.get("/api/plans", (_req, res) => {
    res.json({ ok: true, plans: store.listPlans(), activePlan: store.getActivePlan() || null });
  });

  app.get("/api/plans/:id", (req, res) => {
    const record = store.getPlan(req.params.id);
    if (!record) {
      res.status(404).json({ ok: false, error: "未找到该实验计划" });
      return;
    }
    res.json({ ok: true, plan: record });
  });

  app.post("/api/plans/:id/select", (req, res) => {
    try {
      const record = store.setActivePlan(req.params.id);
      res.json({ ok: true, activePlan: record });
    } catch (err) {
      res.status(404).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.put("/api/plans/:id", (req, res) => {
    try {
      const updated = store.updatePlan(req.params.id, req.body as ExperimentPlan);
      res.json({ ok: true, activePlan: updated });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/plans/:id/check", (req, res) => {
    try {
      const moduleCode = String(req.body?.module_code || "");
      const seq = Number(req.body?.seq || 0);
      const checked = Boolean(req.body?.checked);
      const updated = store.toggleChecklistItem(req.params.id, moduleCode, seq, checked);
      res.json({ ok: true, activePlan: updated });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.post("/api/plans/:id/approve", (req, res) => {
    try {
      const approvedBy = String(req.body?.approved_by || "实验员");
      const approved = store.approvePlan(req.params.id, approvedBy);
      res.json({ ok: true, activePlan: approved });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.delete("/api/plans/:id", (req, res) => {
    store.deletePlan(req.params.id);
    const activePlan = store.getActivePlan() || null;
    broadcast("plan_updated", { activePlan, plans: store.listPlans() });
    res.json({ ok: true, activePlan, plans: store.listPlans() });
  });

  app.get("/api/plans/:id/markdown", (req, res) => {
    const record = store.getPlan(req.params.id);
    if (!record) {
      res.status(404).json({ ok: false, error: "未找到该实验计划" });
      return;
    }
    const md = renderExperimentPlanMarkdown(record.plan);
    if (req.query.download === "1") {
      res.setHeader("Content-Type", "text/markdown; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${record.plan.plan_id}.md"`);
      res.send(md);
      return;
    }
    res.json({ ok: true, markdown: md });
  });

  // --- ESP32-C3 / 0.96" OLED 设备渲染与双向同步接口 ---

  const bundleCache = new Map<string, CompiledDeviceBundle>();
  const getCompiledBundle = (planId?: string): CompiledDeviceBundle => {
    const record = planId ? store.getPlan(planId) : store.getActivePlan();
    if (!record) {
      throw new Error("当前没有可下发给设备的实验计划");
    }
    const cacheKey = `${record.plan.plan_id}@${record.updated_at}`;
    const cached = bundleCache.get(cacheKey);
    if (cached) return cached;
    const compiled = compilePlanForOled(record);
    bundleCache.clear();
    bundleCache.set(cacheKey, compiled);
    return compiled;
  };

  // 获取本机局域网 IP（方便填入 ESP32-C3 固件配置）
  app.get("/api/device/lan-info", (req, res) => {
    const nets = os.networkInterfaces();
    const ips: string[] = [];
    for (const list of Object.values(nets)) {
      for (const info of list || []) {
        if (info.family === "IPv4" && !info.internal) {
          ips.push(info.address);
        }
      }
    }
    const hostHeader = req.headers.host || `localhost:${process.env.PORT || 3000}`;
    const port = hostHeader.includes(":") ? hostHeader.split(":")[1] : String(process.env.PORT || 3000);
    res.json({
      ok: true,
      port: Number(port),
      lan_urls: ips.map((ip) => `http://${ip}:${port}`),
    });
  });

  // ESP32-C3 轻量 Manifest 接口（不含图片字节，约 2-3 KB，方便 ArduinoJson 极速解析）
  app.get("/api/device/active", (req, res) => {
    try {
      const requested = typeof req.query.plan_id === "string" && req.query.plan_id.trim() ? req.query.plan_id.trim() : undefined;
      const planId = requested || targetDevicePlanId || undefined;
      const bundle = getCompiledBundle(planId);
      res.json({
        ok: true,
        plan_id: bundle.plan_id,
        title: bundle.title,
        status: bundle.status,
        updated_at: bundle.updated_at,
        push_seq: devicePushSeq,
        profile: bundle.profile,
        screen_width: bundle.screen_width,
        screen_height: bundle.screen_height,
        header_height: bundle.header_height,
        content_width: bundle.content_width,
        content_height: bundle.content_height,
        bytes_per_frame: bundle.bytes_per_frame,
        total_cards: bundle.cards.length,
        cards: bundle.cards.map(({ bitmap: _b, text_lines: _t, ...meta }) => meta),
      });
    } catch (err) {
      res.status(404).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // ESP32-C3 原始二进制位图接口（每帧固定 768 字节，可直接传给 SSD1306 drawBitmap）
  app.get("/api/device/frame/:planId/:index.bin", (req, res) => {
    try {
      const bundle = getCompiledBundle(req.params.planId);
      const idx = Number(req.params.index);
      const card = bundle.cards[idx];
      if (!card) {
        res.status(404).send("Frame not found");
        return;
      }
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Length", String(card.bitmap.byteLength));
      res.setHeader("Cache-Control", "no-store");
      res.send(Buffer.from(card.bitmap));
    } catch (err) {
      res.status(404).send(err instanceof Error ? err.message : String(err));
    }
  });

  // Web 端 128×64 像素级预览接口（携带 base64 位图）
  app.get("/api/device/preview/:planId", (req, res) => {
    try {
      const bundle = getCompiledBundle(req.params.planId);
      res.json({
        ok: true,
        plan_id: bundle.plan_id,
        title: bundle.title,
        status: bundle.status,
        profile: bundle.profile,
        screen_width: bundle.screen_width,
        screen_height: bundle.screen_height,
        header_height: bundle.header_height,
        content_width: bundle.content_width,
        content_height: bundle.content_height,
        bytes_per_frame: bundle.bytes_per_frame,
        cards: bundle.cards.map((c) => ({
          index: c.index,
          kind: c.kind,
          module_code: c.module_code,
          seq: c.seq,
          badge: c.badge,
          duration_sec: c.duration_sec,
          checked: c.checked,
          warning: c.warning,
          text_lines: c.text_lines,
          bitmap_b64: Buffer.from(c.bitmap).toString("base64"),
        })),
      });
    } catch (err) {
      res.status(404).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 一键清空勾选（开启新批次复做实验）
  app.post("/api/plans/:id/reset-check", (req, res) => {
    try {
      const updated = store.resetChecklist(req.params.id);
      res.json({ ok: true, activePlan: updated });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  // 在网页端点击「推送到 ESP32-C3」：锁定目标计划并递增 push_seq，ESP32 下次心跳自动拉取切换
  app.post("/api/device/push", (req, res) => {
    try {
      const planId = String(req.body?.plan_id || store.getActivePlan()?.plan.plan_id || "");
      const record = store.getPlan(planId);
      if (!record) {
        res.status(404).json({ ok: false, error: "未找到要推送的实验计划" });
        return;
      }
      targetDevicePlanId = record.plan.plan_id;
      devicePushSeq += 1;
      const status = getPublicDeviceStatus();
      broadcast("device_status", status);
      res.json({
        ok: true,
        target_plan_id: targetDevicePlanId,
        push_seq: devicePushSeq,
        deviceStatus: status,
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get("/api/device/status", (_req, res) => {
    res.json({ ok: true, deviceStatus: getPublicDeviceStatus() });
  });

  // ESP32-C3 每 3 秒轻量心跳：上报当前页面位置，并获取目标计划与双向勾选掩码
  app.post("/api/device/heartbeat", (req, res) => {
    const body = req.body || {};
    const now = Date.now();
    const remoteIp =
      typeof body.ip === "string" && body.ip.trim()
        ? body.ip.trim()
        : (req.socket.remoteAddress || "").replace(/^::ffff:/, "");

    liveDevice = {
      device_id: String(body.device_id || "luatos-esp32c3"),
      ip: remoteIp,
      rssi: Number(body.rssi ?? 0),
      plan_id: String(body.plan_id || ""),
      current_index: Number(body.current_index ?? 0),
      module_code: String(body.module_code || ""),
      seq: Number(body.seq ?? 0),
      last_seen: new Date(now).toISOString(),
      last_seen_ms: now,
    };

    const status = getPublicDeviceStatus();
    broadcast("device_status", status);

    const desiredPlanId = targetDevicePlanId || store.getActivePlan()?.plan.plan_id || "";
    let checkedBits = "";
    let updatedAt = "";
    if (desiredPlanId && store.getPlan(desiredPlanId)) {
      const bundle = getCompiledBundle(desiredPlanId);
      updatedAt = bundle.updated_at;
      checkedBits = bundle.cards.map((c) => (c.checked ? "1" : "0")).join("");
    }

    res.json({
      ok: true,
      target_plan_id: desiredPlanId,
      push_seq: devicePushSeq,
      updated_at: updatedAt,
      checked_bits: checkedBits,
    });
  });

  // ESP32-C3 按键勾选 / 计时 / 异常事件回传，实时同步更新电脑端 A4 SOP 勾选态！
  app.post("/api/device/sync", (req, res) => {
    try {
      const planId = String(req.body?.plan_id || store.getActivePlan()?.plan.plan_id || "");
      const moduleCode = String(req.body?.module_code || "");
      const seq = Number(req.body?.seq || 0);
      const checked = req.body?.checked !== false;
      const eventType = String(req.body?.event_type || "check");
      const deviceId = String(req.body?.device_id || "esp32c3-oled");

      if (!planId) {
        res.status(400).json({ ok: false, error: "缺少 plan_id" });
        return;
      }

      if (liveDevice && deviceId !== "web-oled-preview") {
        liveDevice.plan_id = planId;
        liveDevice.module_code = moduleCode;
        liveDevice.seq = seq;
        if (typeof req.body?.current_index === "number") {
          liveDevice.current_index = req.body.current_index;
        }
        liveDevice.last_seen = new Date().toISOString();
        liveDevice.last_seen_ms = Date.now();
        broadcast("device_status", getPublicDeviceStatus());
      }

      let updatedPlan = store.getPlan(planId) || null;
      if (eventType === "check" && moduleCode && seq > 0) {
        updatedPlan = store.toggleChecklistItem(planId, moduleCode, seq, checked);
      }

      broadcast("device_event", {
        device_id: deviceId,
        plan_id: planId,
        module_code: moduleCode,
        seq,
        checked,
        event_type: eventType,
        timestamp: new Date().toISOString(),
      });

      res.json({ ok: true, activePlan: updatedPlan });
    } catch (err) {
      res.status(400).json({ ok: false, error: err instanceof Error ? err.message : String(err) });
    }
  });

  const close = async () => {
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    await new Promise<void>((resolve) => server.close(() => resolve()));
  };

  return { app, server, wss, store, agent, close };
}

const isDirectRun =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  const port = Number(process.env.PORT || 3000);
  const instance = createPipettePilotApp();
  const info = instance.agent.getRuntimeInfo();

  instance.server.listen(port, () => {
    console.log("");
    console.log("  🧪 PipettePilot Agent 已启动");
    if (!fs.existsSync(path.join(PUBLIC_DIR, "index.html"))) {
      console.log("  ⚠ 未找到前端构建产物，请先运行: npm run build:web（或 npm run dev）");
    }
    console.log(`  ➜ Web 界面: http://localhost:${port}`);
    console.log(
      `  ➜ 模型模式: ${info.effectiveMode === "mock" ? "离线引擎 (Mock)" : `${info.model} @ ${info.baseUrl}`}`,
    );
    console.log("");
  });

  const shutdown = async () => {
    await instance.close();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
