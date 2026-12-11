export type StepType = "action" | "timer" | "confirm";

/**
 * 与 README.md 第 5 节严格对齐的微步骤结构
 */
export interface ProtocolStep {
  step_id: number;
  type: StepType;
  title: string;
  instruction: string;
  highlight: string;
  warning: string;
  duration_sec: number;
  repeat_count: number;
}

export interface ReagentSummaryItem {
  name: string;
  per_sample: string;
  total_with_overage: string;
  notes?: string;
}

/**
 * 与 README.md 第 5 节严格对齐的 Protocol JSON
 */
export interface Protocol {
  protocol_id: string;
  title: string;
  created_by: string;
  created_at?: string;
  sample_summary?: string;
  overage_percent?: number;
  reagents?: ReagentSummaryItem[];
  steps: ProtocolStep[];
}

export type ProtocolStatus = "draft" | "approved" | "pushed" | "running" | "completed";

export interface ValidationIssue {
  level: "error" | "warning";
  step_id?: number;
  field?: string;
  message: string;
}

export interface ProtocolValidationResult {
  valid: boolean;
  issues: ValidationIssue[];
}

export interface ProtocolDraftRecord {
  protocol: Protocol;
  status: ProtocolStatus;
  validation: ProtocolValidationResult;
  updated_at: string;
  approved_at?: string;
  approved_by?: string;
  pushed_at?: string;
  target_device?: string;
}

export type ExecutionEventType =
  | "protocol_started"
  | "step_enter"
  | "repeat_tick"
  | "timer_start"
  | "timer_done"
  | "step_complete"
  | "step_back"
  | "anomaly"
  | "protocol_completed";

export interface ExecutionEvent {
  event_id: string;
  protocol_id: string;
  step_id: number;
  step_title?: string;
  event_type: ExecutionEventType;
  timestamp: string;
  detail?: string;
  repeat_current?: number;
  repeat_total?: number;
  elapsed_sec?: number;
  planned_sec?: number;
  agent_advice?: string;
}

export interface ActiveTimerState {
  step_id: number;
  step_title: string;
  duration_sec: number;
  remaining_sec: number;
  status: "idle" | "running" | "paused" | "finished";
  started_at?: string;
  finished_at?: string;
}

export interface Esp32DeviceState {
  connected: boolean;
  mode: "virtual" | "hardware";
  hardware_url?: string;
  protocol: Protocol | null;
  current_step_index: number;
  repeat_current: number;
  completed_steps: number[];
  timer: ActiveTimerState | null;
  background_timers: ActiveTimerState[];
  buzzer_active: boolean;
  buzzer_reason?: string;
  led_color: "off" | "green" | "amber" | "red" | "cyan";
  finished: boolean;
  last_updated: string;
}

export interface ElnRecord {
  protocol_id: string;
  title: string;
  generated_at: string;
  markdown: string;
  file_path?: string;
}

const HAZARD_KEYWORDS = [
  "强酸",
  "强碱",
  "盐酸",
  "硫酸",
  "硝酸",
  "氢氟酸",
  "氯仿",
  "苯酚",
  "trizol",
  "多聚甲醛",
  "pfa",
  "甲醛",
  "戊二醛",
  "叠氮化钠",
  "溴化乙锭",
  "β-巯基乙醇",
  "巯基乙醇",
  "甲醇",
  "丙酮",
  "dmso",
  "液氮",
  "紫外",
  "uv",
  "胰酶",
];

/**
 * 规范化常用生物实验符号，适配 ESP32 字库（μL、°C、×g、rpm）
 */
export function normalizeBioSymbols(text: string): string {
  return text
    .replace(/\buL\b/g, "μL")
    .replace(/\bul\b/g, "μL")
    .replace(/\bug\b/g, "μg")
    .replace(/\buM\b/g, "μM")
    .replace(/(\d)\s*℃/g, "$1 °C")
    .replace(/(\d)\s*°C/g, "$1°C")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * 校验 Protocol JSON 是否满足小屏显示与实验室安全规范
 */
export function validateProtocol(protocol: Protocol): ProtocolValidationResult {
  const issues: ValidationIssue[] = [];

  if (!protocol.protocol_id || !protocol.protocol_id.trim()) {
    issues.push({ level: "error", field: "protocol_id", message: "缺少 protocol_id" });
  }
  if (!protocol.title || !protocol.title.trim()) {
    issues.push({ level: "error", field: "title", message: "缺少实验标题 title" });
  }
  if (!Array.isArray(protocol.steps) || protocol.steps.length === 0) {
    issues.push({ level: "error", field: "steps", message: "实验步骤不能为空" });
    return { valid: false, issues };
  }

  protocol.steps.forEach((step, idx) => {
    const expectedId = idx + 1;
    if (step.step_id !== expectedId) {
      issues.push({
        level: "warning",
        step_id: step.step_id,
        field: "step_id",
        message: `步骤编号建议连续递增（期望 ${expectedId}，当前为 ${step.step_id}）`,
      });
    }

    if (!["action", "timer", "confirm"].includes(step.type)) {
      issues.push({
        level: "error",
        step_id: step.step_id,
        field: "type",
        message: `无效步骤类型: ${String(step.type)}`,
      });
    }

    if (!step.title || !step.title.trim()) {
      issues.push({
        level: "error",
        step_id: step.step_id,
        field: "title",
        message: "步骤标题不能为空",
      });
    }

    if (!step.instruction || !step.instruction.trim()) {
      issues.push({
        level: "error",
        step_id: step.step_id,
        field: "instruction",
        message: "步骤说明不能为空",
      });
    } else if (step.instruction.length > 55) {
      issues.push({
        level: "warning",
        step_id: step.step_id,
        field: "instruction",
        message: `小屏步骤字数为 ${step.instruction.length} 字，建议精简至 30–50 字以内以便超净台余光速读`,
      });
    }

    if (!step.highlight || !step.highlight.trim()) {
      issues.push({
        level: "warning",
        step_id: step.step_id,
        field: "highlight",
        message: "缺少 highlight 高亮核心参数（体积/时长/温度）",
      });
    }

    if (step.type === "timer" && (!Number.isFinite(step.duration_sec) || step.duration_sec <= 0)) {
      issues.push({
        level: "error",
        step_id: step.step_id,
        field: "duration_sec",
        message: "timer 类型步骤必须设置大于 0 的 duration_sec（秒）",
      });
    }

    if (!Number.isFinite(step.duration_sec) || step.duration_sec < 0) {
      issues.push({
        level: "error",
        step_id: step.step_id,
        field: "duration_sec",
        message: "duration_sec 不能为负数",
      });
    }

    if (!Number.isInteger(step.repeat_count) || step.repeat_count < 1) {
      issues.push({
        level: "error",
        step_id: step.step_id,
        field: "repeat_count",
        message: "repeat_count 必须为 >= 1 的整数",
      });
    }

    const combinedText = `${step.title} ${step.instruction} ${step.highlight}`.toLowerCase();
    const matchedHazard = HAZARD_KEYWORDS.find((kw) => combinedText.includes(kw.toLowerCase()));
    if (matchedHazard && (!step.warning || !step.warning.trim())) {
      issues.push({
        level: "warning",
        step_id: step.step_id,
        field: "warning",
        message: `检测到潜在风险/敏感操作关键词「${matchedHazard}」，建议填写底部警示条 warning`,
      });
    }
  });

  const valid = !issues.some((i) => i.level === "error");
  return { valid, issues };
}

/**
 * 清理并规范化 Protocol（确保编号连续、符号规范）
 */
export function normalizeProtocol(raw: Protocol): Protocol {
  return {
    ...raw,
    protocol_id: raw.protocol_id.trim().replace(/\s+/g, "_"),
    title: normalizeBioSymbols(raw.title),
    created_by: raw.created_by || "Pi Agent",
    created_at: raw.created_at || new Date().toISOString(),
    steps: raw.steps.map((step, index) => ({
      step_id: index + 1,
      type: step.type,
      title: normalizeBioSymbols(step.title),
      instruction: normalizeBioSymbols(step.instruction),
      highlight: normalizeBioSymbols(step.highlight),
      warning: normalizeBioSymbols(step.warning || ""),
      duration_sec: Math.max(0, Math.round(step.duration_sec || 0)),
      repeat_count: Math.max(1, Math.round(step.repeat_count || 1)),
    })),
  };
}
