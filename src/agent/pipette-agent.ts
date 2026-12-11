import { Agent, type AgentEvent } from "@mariozechner/pi-agent-core";
import { type Message, type Model, streamSimple } from "@mariozechner/pi-ai";
import type { SessionStore } from "../store/session-store.js";
import type { AgentMode, AgentRuntimeInfo, ApiFormat } from "../types/agent-config.js";
import type { StoredChatMessage } from "../types/plan.js";
import { createMockStreamFn } from "./mock-stream.js";
import { discoverModels, inferApiFormat, isLoopbackHost, normalizeApiBaseUrl, normalizeModelIds } from "./model-catalog.js";
import { createPipetteTools } from "./tools.js";

export interface PipetteAgentConfig {
  mode: AgentMode;
  baseUrl: string;
  apiFormat: ApiFormat;
  apiKey: string;
  model: string;
  models: string[];
  provider: string;
  contextWindow: number;
  maxTokens: number;
}

export const PIPETTE_PILOT_SYSTEM_PROMPT = `你是 PipettePilot——专注生物湿实验（Wet Lab）的资深实验规划与 SOP 编写 Agent。

你的核心输出目标：生成**一线实验室台面可直接打印、逐页勾选执行的多页标准实验计划手册（SOP Booklet）**，风格严格对齐高质量实验室分步操作手册。

### 一、确定性计算红线（严禁心算）
凡是涉及定量配液与换算，**必须先调用对应计算工具**，拿到精确数值后再写入实验计划表格：
- DNA/引物/Oligo 干粉复溶与 A/B 分装 → 调用 \`calculate_oligo_resuspension\`（\`V(μL) = 1000 × n(nmol) / C(μM)\`）
- 多孔/多管配液与余量（overage） → 调用 \`calculate_reagent_mix\`
- 浓度/倍数稀释（\`C1V1=C2V2\`、\`1:1000\`） → 调用 \`calculate_dilution\`
- 摩尔浓度干粉称量（\`m = M × MW × V\`） → 调用 \`calculate_molarity_recipe\`
- 离心力 \`×g\` 与 \`rpm\` 换算 → 调用 \`calculate_centrifuge_rcf\`

### 二、多页实验计划（save_experiment_plan）编写标准
当用户要求设计、规划或整理实验计划时，**必须调用 \`save_experiment_plan\`**，并遵循以下严苛文档结构：
1. **按实验阶段分页拆解为编号模块（\`01\`, \`02\`, \`03\` ...）**，每个模块对应 1 页可独立执行的 A4 操作单（典型结构如：\`01 复溶/准备与分装\` → \`02 工作液/缓冲液配制\` → \`03 核心反应/细胞操作\` → \`04 检测/电泳/成像\` → \`05 结果判读与剩余样品保存\` → \`06 用量核算、批次记录与参考依据\`；也可按实验复杂度拆为 3–9 页）。
2. **每一页模块必须结构严谨、语言极简克制**：
   - \`summary\`：一句话说清本页边界与硬约束（例如「A 份本次直接组装；B 份保存。全程不加 TCEP、不用脱盐柱。」）。
   - \`materials\`（本页材料表）：按「试剂/样品」「耗材」「设备」「标签」归类，注明精确规格与数量。
   - \`tables\`（定量核心表）：直接给出精确到 \`μL\`/\`mL\`/\`mg\`/\`μM\` 的配液表、稀释表、分装表、对照表、泳道表或余量核算表，**绝不让实验员在台面心算**。
   - \`checklist\`（操作表）：每条控制在 1–2 个短句，一行只做一件事，按实际动作顺序编号（1, 2, 3...），便于打印后打勾 \`□\`。
   - \`special_cases\`（条件分支与记录表，按需添加）：包括「已复溶/浓度不符时怎么处理」「本次不使用的材料」「现象 → 记录/下一步判读表」「标签模板」「现场填写记录表（可用 \`________________\` 留出填写横线）」。
   - \`notes\`（注意事项）：3–5 条短句提醒，明确防呆要点、安全警示与**结论适用边界**（不夸大结论、区分技术重复与独立重复）。
3. **增量修改**：当用户要求修改某一页（如修改第 03 页配方或补充一页），先调用 \`get_current_plan\`，再用 \`update_plan_module\` 定向更新。
4. **对话回复简洁清晰**：调用 \`save_experiment_plan\` 后，在对话中简明列出本版计划的页数目录、核心算好的配液量及关键注意事项，提示用户可在右侧展开逐页审阅、勾选或一键打印 PDF。`;

function sanitizeApiKey(raw: string): string {
  return raw.trim().replace(/^Bearer\s+/i, "").trim();
}

export function loadAgentConfigFromEnv(saved?: Partial<PipetteAgentConfig> | null): PipetteAgentConfig {
  const rawMode = (saved?.mode || process.env.AGENT_MODE || "auto").toLowerCase();
  const mode: AgentMode =
    rawMode === "llm" || rawMode === "mock" || rawMode === "auto" ? rawMode : "auto";
  const baseUrl = (saved?.baseUrl || process.env.LLM_BASE_URL || "https://api.deepseek.com/v1").trim().replace(/\/+$/, "");
  const apiFormat = saved?.apiFormat === "anthropic" || saved?.apiFormat === "openai" ? saved.apiFormat : inferApiFormat(baseUrl);
  const model = saved?.model || process.env.LLM_MODEL || "deepseek-chat";

  return {
    mode,
    baseUrl: apiFormat === "anthropic" ? baseUrl.replace(/\/v1$/i, "") : baseUrl,
    apiFormat,
    apiKey: sanitizeApiKey(saved?.apiKey ?? process.env.LLM_API_KEY ?? ""),
    model,
    models: normalizeModelIds([...(Array.isArray(saved?.models) ? saved.models : []), model]),
    provider: saved?.provider || process.env.LLM_PROVIDER || "openai-compatible",
    contextWindow: saved?.contextWindow ?? Number(process.env.LLM_CONTEXT_WINDOW || 64000),
    maxTokens: saved?.maxTokens ?? Number(process.env.LLM_MAX_TOKENS || 16384),
  };
}

export class PipettePilotAgent {
  private readonly agent: Agent;
  private readonly store: SessionStore;
  private config: PipetteAgentConfig;
  private effectiveMode: "llm" | "mock";
  private readonly mockStreamFn = createMockStreamFn();
  private busy: Promise<void> = Promise.resolve();
  private pendingChats = 0;

  constructor(store: SessionStore, config?: Partial<PipetteAgentConfig>) {
    this.store = store;
    const persisted = config ? null : store.loadAgentConfig();
    this.config = loadAgentConfigFromEnv(config ?? persisted);
    this.effectiveMode = this.resolveEffectiveMode(this.config);

    const tools = createPipetteTools({ store });

    this.agent = new Agent({
      initialState: {
        systemPrompt: PIPETTE_PILOT_SYSTEM_PROMPT,
        model: this.buildModel(this.config, this.effectiveMode),
        thinkingLevel: "off",
        tools,
      },
      streamFn: this.effectiveMode === "mock" ? this.mockStreamFn : streamSimple,
      getApiKey: () => this.config.apiKey || "not-needed",
      toolExecution: "sequential",
    });
  }

  private resolveEffectiveMode(cfg: PipetteAgentConfig): "llm" | "mock" {
    if (cfg.mode === "mock") return "mock";
    if (cfg.mode === "llm") return "llm";
    let isLocalEndpoint = false;
    try {
      isLocalEndpoint = isLoopbackHost(new URL(cfg.baseUrl).hostname);
    } catch {
      // Fall back to Mock for an invalid endpoint with no API key.
    }
    return cfg.apiKey.length > 0 || isLocalEndpoint ? "llm" : "mock";
  }

  private buildModel(
    cfg: PipetteAgentConfig,
    effectiveMode: "llm" | "mock",
  ): Model<"openai-completions"> | Model<"anthropic-messages"> {
    if (effectiveMode === "mock") {
      return {
        id: "pipette-mock-v1",
        name: "PipettePilot Offline Mock",
        api: "openai-completions",
        provider: "pipette-mock",
        baseUrl: cfg.baseUrl,
        reasoning: false,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: cfg.contextWindow,
        maxTokens: cfg.maxTokens,
      };
    }

    // 支持 Anthropic 兼容端点（如 MiniMax 官方推荐的 https://api.minimaxi.com/anthropic）
    if (cfg.apiFormat === "anthropic") {
      return {
        id: cfg.model,
        name: cfg.model,
        api: "anthropic-messages",
        provider: cfg.baseUrl.includes("minimaxi.com") ? "minimax-cn" : cfg.provider,
        baseUrl: cfg.baseUrl,
        reasoning: true,
        input: ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: cfg.contextWindow,
        maxTokens: cfg.maxTokens,
      };
    }

    return {
      id: cfg.model,
      name: cfg.model,
      api: "openai-completions",
      provider: cfg.provider,
      baseUrl: cfg.baseUrl,
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: cfg.contextWindow,
      maxTokens: cfg.maxTokens,
      compat: {
        supportsStore: false,
        supportsDeveloperRole: false,
        supportsReasoningEffort: false,
        supportsStrictMode: false,
        supportsUsageInStreaming: true,
        maxTokensField: "max_tokens",
        requiresReasoningContentOnAssistantMessages: false,
      },
    };
  }

  getRuntimeInfo(): AgentRuntimeInfo {
    return {
      configuredMode: this.config.mode,
      effectiveMode: this.effectiveMode,
      model: this.effectiveMode === "mock" ? "离线引擎 (Mock)" : this.config.model,
      modelId: this.config.model,
      models: this.config.models,
      baseUrl: this.config.baseUrl,
      apiFormat: this.config.apiFormat,
      provider: this.config.provider,
      hasApiKey: this.config.apiKey.length > 0,
    };
  }

  get isBusy(): boolean {
    return this.pendingChats > 0;
  }

  async discoverModels(input: { baseUrl: string; apiFormat?: ApiFormat; apiKey?: string }): Promise<string[]> {
    const format = input.apiFormat ?? inferApiFormat(input.baseUrl);
    const baseUrl = normalizeApiBaseUrl(input.baseUrl, format);
    const key = input.apiKey !== undefined
      ? sanitizeApiKey(input.apiKey)
      : baseUrl === this.config.baseUrl ? this.config.apiKey : "";
    return discoverModels(baseUrl, format, key);
  }

  updateRuntimeConfig(patch: Partial<PipetteAgentConfig>): AgentRuntimeInfo {
    const apiFormat = patch.apiFormat ?? (patch.baseUrl && patch.baseUrl !== this.config.baseUrl
      ? inferApiFormat(patch.baseUrl) : this.config.apiFormat);
    const baseUrl = patch.baseUrl !== undefined || patch.apiFormat !== undefined
      ? normalizeApiBaseUrl(patch.baseUrl ?? this.config.baseUrl, apiFormat) : this.config.baseUrl;
    const sameEndpoint = baseUrl === this.config.baseUrl;
    const apiKey = patch.apiKey !== undefined ? sanitizeApiKey(patch.apiKey) : sameEndpoint ? this.config.apiKey : "";
    const sameConnection = sameEndpoint && apiFormat === this.config.apiFormat && apiKey === this.config.apiKey;
    const model = patch.model ?? this.config.model;
    const nextConfig = {
      ...this.config,
      ...patch,
      baseUrl,
      apiFormat,
      apiKey,
      model,
      models: normalizeModelIds([...(patch.models ?? (sameConnection ? this.config.models : [])), model]),
    };
    const effectiveMode = this.resolveEffectiveMode(nextConfig);
    const runtimeModel = this.buildModel(nextConfig, effectiveMode);
    this.store.saveAgentConfig({
      mode: nextConfig.mode,
      baseUrl,
      apiFormat,
      apiKey,
      model,
      models: nextConfig.models,
      provider: nextConfig.provider,
    });
    this.config = nextConfig;
    this.effectiveMode = effectiveMode;
    this.agent.state.model = runtimeModel;
    this.agent.streamFn = effectiveMode === "mock" ? this.mockStreamFn : streamSimple;

    return this.getRuntimeInfo();
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    return this.agent.subscribe((event) => {
      listener(event);
    });
  }

  reset(): void {
    this.agent.reset();
  }

  /**
   * 切换左侧历史会话时，将已保存的对话记录还原到 pi-agent-core 的上下文中
   */
  restoreConversation(stored: StoredChatMessage[]): void {
    const restored: Message[] = [];
    const zeroUsage = {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    };
    for (const m of stored) {
      const ts = new Date(m.timestamp).getTime() || Date.now();
      if (m.role === "user") {
        // 如果上一条也是 user（说明上一轮 assistant 报错被跳过），避免连续 user 触发严格 API 报错
        if (restored.length > 0 && restored[restored.length - 1].role === "user") {
          restored.pop();
        }
        restored.push({ role: "user", content: m.text, timestamp: ts });
      } else if (
        m.text.trim() &&
        !m.text.startsWith("> ⚠️") &&
        m.text.trim() !== "（无文本输出）"
      ) {
        restored.push({
          role: "assistant",
          content: [{ type: "text", text: m.text }],
          api: this.agent.state.model.api,
          provider: this.agent.state.model.provider,
          model: this.agent.state.model.id,
          usage: zeroUsage,
          stopReason: "stop",
          timestamp: ts,
        });
      }
    }
    // 确保恢复后的上下文不以悬挂的 user 结尾
    if (restored.length > 0 && restored[restored.length - 1].role === "user") {
      restored.pop();
    }
    this.agent.reset();
    this.agent.state.messages = restored;
  }

  /**
   * 当 OpenAI 兼容接口返回 HTTP 200 但流内无 choices（例如 MiniMax 返回 base_resp 错误体）时，
   * 探测一次原始错误详情，避免静默显示“无文本输出”。
   */
  private async diagnoseEmptyOpenAiResponse(): Promise<string | null> {
    if (this.effectiveMode !== "llm" || this.config.apiFormat === "anthropic") return null;
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      const resp = await fetch(`${this.config.baseUrl}/chat/completions`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(this.config.apiKey ? { Authorization: `Bearer ${this.config.apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: this.config.model,
          messages: [{ role: "user", content: "ping" }],
          max_tokens: 16,
          stream: false,
        }),
        signal: controller.signal,
      }).finally(() => clearTimeout(timer));

      const raw = await resp.text();
      try {
        const json = JSON.parse(raw) as {
          error?: { message?: string; code?: string | number };
          base_resp?: { status_code?: number; status_msg?: string };
        };
        if (json.base_resp && json.base_resp.status_code && json.base_resp.status_code !== 0) {
          return `接口返回错误 (${json.base_resp.status_code}): ${json.base_resp.status_msg || "未知错误"}（请核对 Model ID「${this.config.model}」和接口地址是否正确）`;
        }
        if (json.error?.message) {
          return `接口返回错误: ${json.error.message}`;
        }
      } catch {
        if (!resp.ok) return `HTTP ${resp.status}: ${raw.slice(0, 200)}`;
      }
    } catch {
      // 忽略诊断请求自身异常
    }
    return null;
  }

  async chat(input: string): Promise<{
    reply: string;
    toolCalls: Array<{ id: string; toolName: string; args: unknown; result: unknown; isError: boolean }>;
    errorMessage?: string;
  }> {
    let resultPayload = {
      reply: "",
      toolCalls: [] as Array<{ id: string; toolName: string; args: unknown; result: unknown; isError: boolean }>,
      errorMessage: undefined as string | undefined,
    };

    const run = async () => {
      const prevMessages = [...this.agent.state.messages];
      const startIndex = prevMessages.length;
      const toolCalls: Array<{ id: string; toolName: string; args: unknown; result: unknown; isError: boolean }> = [];
      const pendingArgs = new Map<string, unknown>();

      const unsub = this.agent.subscribe((event) => {
        if (event.type === "tool_execution_start") {
          pendingArgs.set(event.toolCallId, event.args);
        } else if (event.type === "tool_execution_end") {
          toolCalls.push({
            id: event.toolCallId,
            toolName: event.toolName,
            args: pendingArgs.get(event.toolCallId),
            result: event.result?.details ?? event.result,
            isError: event.isError,
          });
        }
      });

      try {
        await this.agent.prompt(input);
        await this.agent.waitForIdle();
      } finally {
        unsub();
      }

      const newMessages = this.agent.state.messages.slice(startIndex);
      const assistantTexts: string[] = [];
      const thinkingTexts: string[] = [];
      let lastStopReason = "";
      let inlineError: string | undefined;

      for (const msg of newMessages) {
        if (msg.role === "assistant") {
          lastStopReason = msg.stopReason || lastStopReason;
          if (msg.errorMessage) inlineError = msg.errorMessage;
          for (const part of msg.content) {
            if (part.type === "text" && part.text.trim()) {
              assistantTexts.push(part.text.trim());
            } else if (part.type === "thinking" && part.thinking.trim()) {
              thinkingTexts.push(part.thinking.trim());
            }
          }
        }
      }

      let finalError = this.agent.state.errorMessage || inlineError;
      let reply = assistantTexts.join("\n\n");

      if (!reply && !finalError) {
        if (toolCalls.length > 0) {
          reply = `已完成 ${toolCalls.length} 项工具调用，结果已更新到右侧实验计划面板。`;
        } else if (thinkingTexts.length > 0) {
          reply = `${thinkingTexts.join("\n\n")}\n\n> ⚠️ 模型仅输出了思考过程（stopReason: ${lastStopReason || "unknown"}），未输出最终答复。可尝试调大 \`LLM_MAX_TOKENS\` 或换用标准对话模型。`;
        } else {
          const diagnosed = await this.diagnoseEmptyOpenAiResponse();
          if (diagnosed) {
            finalError = diagnosed;
          } else {
            finalError = `模型返回空响应（model=${this.config.model}, stopReason=${lastStopReason || "none"}）。请检查 Model ID 是否存在、端点协议是否匹配，或切换至 Anthropic 端点。`;
          }
        }
      }

      // 失败轮次自动回滚 Agent 内存上下文，防止空错误消息污染后续对话
      if (finalError && assistantTexts.length === 0 && toolCalls.length === 0) {
        this.agent.state.messages = prevMessages;
      }

      resultPayload = {
        reply: reply || finalError || "（无文本输出）",
        toolCalls,
        errorMessage: finalError,
      };
    };

    this.pendingChats++;
    const next = this.busy.then(run, run).finally(() => { this.pendingChats--; });
    this.busy = next.then(
      () => undefined,
      () => undefined,
    );
    await next;
    return resultPayload;
  }
}
