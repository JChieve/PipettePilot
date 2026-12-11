/**
 * 实验计划（多页标准实验室 SOP 手册）数据结构
 * 参考实验室一线可打印分步手册规范：
 * 每个模块对应 1 页 A4（01, 02, 03...），包含材料表、定量配方/稀释/分装表、可勾选操作表、
 * 特殊情况/判读/填空记录表、注意事项与页脚元信息。
 */

export interface PlanMaterialItem {
  item: string;
  usage: string;
}

export interface PlanTable {
  title: string;
  headers: string[];
  rows: string[][];
}

export interface PlanChecklistItem {
  seq: number;
  action: string;
  checked?: boolean;
  /** 完成时间戳（ISO 字符串），用于 ELN 记录 */
  completed_at?: string;
  /** 可选：倒计时秒数（便于 ESP32 激活倒计时） */
  duration_sec?: number;
}

export interface PlanModule {
  /** 模块编号，如 "01", "02", "03" */
  code: string;
  /** 模块标题，如 "复溶与对半分装" */
  title: string;
  /** 标题下方一句话核心范围与约束 */
  summary: string;
  /** 本页材料表 */
  materials: PlanMaterialItem[];
  /** 核心定量配方 / 稀释 / 分装 / 泳道 / 用量表 */
  tables: PlanTable[];
  /** 操作表（序号 | 操作 | 完成 □） */
  checklist: PlanChecklistItem[];
  /** 条件分支、特殊情况处理、本次不使用材料、判读决策、标签模板或填空记录表 */
  special_cases?: PlanTable[];
  /** 注意事项（序号 | 短句提醒） */
  notes: string[];
}

export interface PlanReference {
  id: string;
  source: string;
}

export interface ExperimentPlan {
  plan_id: string;
  title: string;
  /** 页脚左侧体系摘要，如 "50 μM 工作液 / 20 μL 反应" */
  subtitle?: string;
  date: string;
  created_by: string;
  modules: PlanModule[];
  references?: PlanReference[];
}

export type PlanStatus = "draft" | "approved";

export interface PlanValidationIssue {
  level: "error" | "warning";
  module_code?: string;
  message: string;
}

export interface PlanValidationResult {
  valid: boolean;
  issues: PlanValidationIssue[];
}

export interface ExperimentPlanRecord {
  plan: ExperimentPlan;
  status: PlanStatus;
  validation: PlanValidationResult;
  updated_at: string;
  approved_at?: string;
  approved_by?: string;
  session_id?: string;
}

export interface StoredToolCall {
  id: string;
  name: string;
  args: unknown;
  result?: unknown;
  status: "running" | "done" | "error";
}

export interface StoredChatMessage {
  id: string;
  role: "user" | "assistant";
  text: string;
  tools: StoredToolCall[];
  timestamp: string;
  plan_id?: string;
  plan_title?: string;
  plan_pages?: number;
}

export interface ConversationSession {
  id: string;
  title: string;
  created_at: string;
  updated_at: string;
  messages: StoredChatMessage[];
  active_plan_id?: string;
}

export function normalizeBioText(text: string): string {
  return String(text ?? "")
    .replace(/\buL\b/g, "μL")
    .replace(/\bul\b/g, "μL")
    .replace(/\bug\b/g, "μg")
    .replace(/\buM\b/g, "μM")
    .replace(/(\d)\s*℃/g, "$1°C")
    .trim();
}

function todayIsoDate(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 从中文/英文操作句自动提取明确的计时秒数（例如 "室温放 5 分钟" -> 300, "瞬离 30 s" -> 30, "孵育 1 h" -> 3600）
 */
export function inferDurationSecFromAction(action: string): number {
  const text = action.trim();
  if (!text) return 0;
  // 匹配明确计时动词附近的时间，或清晰的时间量词
  const hourMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:小时|h\b|hr\b)/i);
  if (hourMatch) return Math.round(Number(hourMatch[1]) * 3600);
  const minMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:分钟|min\b)/i);
  if (minMatch) return Math.round(Number(minMatch[1]) * 60);
  const secMatch = text.match(/(\d+)\s*(?:秒钟?|sec\b|s\b)/i);
  if (secMatch) return Math.round(Number(secMatch[1]));
  return 0;
}

export function normalizeExperimentPlan(raw: ExperimentPlan): ExperimentPlan {
  return {
    plan_id: (raw.plan_id || `plan_${Date.now()}`).trim().replace(/\s+/g, "_"),
    title: normalizeBioText(raw.title || "未命名实验计划"),
    subtitle: raw.subtitle ? normalizeBioText(raw.subtitle) : undefined,
    date: raw.date || todayIsoDate(),
    created_by: raw.created_by || "Pi Agent",
    modules: (raw.modules || []).map((mod, idx) => ({
      code: String(mod.code || String(idx + 1).padStart(2, "0")).padStart(2, "0"),
      title: normalizeBioText(mod.title || `步骤模块 ${idx + 1}`),
      summary: normalizeBioText(mod.summary || ""),
      materials: (mod.materials || []).map((m) => ({
        item: normalizeBioText(m.item),
        usage: normalizeBioText(m.usage),
      })),
      tables: (mod.tables || []).map((t) => ({
        title: normalizeBioText(t.title),
        headers: (t.headers || []).map(normalizeBioText),
        rows: (t.rows || []).map((row) => row.map(normalizeBioText)),
      })),
      checklist: (mod.checklist || []).map((c, cIdx) => {
        const cleanAction = normalizeBioText(c.action);
        const explicitSec =
          c.duration_sec !== undefined && c.duration_sec > 0 ? Math.round(c.duration_sec) : 0;
        const durationSec = explicitSec || inferDurationSecFromAction(cleanAction);
        return {
          seq: cIdx + 1,
          action: cleanAction,
          checked: Boolean(c.checked),
          ...(c.completed_at ? { completed_at: c.completed_at } : {}),
          ...(durationSec > 0 ? { duration_sec: durationSec } : {}),
        };
      }),
      special_cases: (mod.special_cases || []).map((t) => ({
        title: normalizeBioText(t.title),
        headers: (t.headers || []).map(normalizeBioText),
        rows: (t.rows || []).map((row) => row.map(normalizeBioText)),
      })),
      notes: (mod.notes || []).map(normalizeBioText).filter(Boolean),
    })),
    references: (raw.references || []).map((r, idx) => ({
      id: r.id || `[${idx + 1}]`,
      source: normalizeBioText(r.source),
    })),
  };
}

export function validateExperimentPlan(plan: ExperimentPlan): PlanValidationResult {
  const issues: PlanValidationIssue[] = [];

  if (!plan.title.trim()) {
    issues.push({ level: "error", message: "缺少实验计划标题 title" });
  }
  if (!Array.isArray(plan.modules) || plan.modules.length === 0) {
    issues.push({ level: "error", message: "实验计划至少需要包含 1 个分页模块 (modules)" });
    return { valid: false, issues };
  }

  for (const mod of plan.modules) {
    if (!mod.title.trim()) {
      issues.push({ level: "error", module_code: mod.code, message: `模块 ${mod.code} 缺少标题` });
    }
    if (!mod.checklist || mod.checklist.length === 0) {
      issues.push({ level: "warning", module_code: mod.code, message: `模块 ${mod.code} 缺少可勾选操作表 (checklist)` });
    }
    if (!mod.materials || mod.materials.length === 0) {
      issues.push({ level: "warning", module_code: mod.code, message: `模块 ${mod.code} 缺少本页材料表 (materials)` });
    }
    for (const tbl of [...mod.tables, ...(mod.special_cases || [])]) {
      if (tbl.headers.length === 0) {
        issues.push({ level: "warning", module_code: mod.code, message: `表格「${tbl.title}」表头为空` });
      }
      for (const row of tbl.rows) {
        if (tbl.headers.length > 0 && row.length !== tbl.headers.length) {
          issues.push({
            level: "warning",
            module_code: mod.code,
            message: `表格「${tbl.title}」存在列数与表头不一致的行`,
          });
          break;
        }
      }
    }
  }

  return { valid: !issues.some((i) => i.level === "error"), issues };
}

/**
 * 将结构化 ExperimentPlan 导出为标准 Markdown 文档（便于归档至 ELN / Notion / Obsidian）
 */
export function renderExperimentPlanMarkdown(plan: ExperimentPlan): string {
  const lines: string[] = [];
  lines.push(`# ${plan.title}`);
  if (plan.subtitle) lines.push(`> ${plan.subtitle} ｜ 日期：${plan.date}`);
  lines.push("");

  const renderTable = (headers: string[], rows: string[][]) => {
    if (headers.length === 0) return;
    lines.push(`| ${headers.join(" | ")} |`);
    lines.push(`| ${headers.map(() => ":---").join(" | ")} |`);
    for (const r of rows) {
      lines.push(`| ${r.join(" | ")} |`);
    }
    lines.push("");
  };

  for (const mod of plan.modules) {
    lines.push(`## ${mod.code} ${mod.title}`);
    if (mod.summary) lines.push(`${mod.summary}\n`);

    if (mod.materials.length > 0) {
      lines.push("### 本页材料表");
      renderTable(
        ["材料", "用途 / 数量"],
        mod.materials.map((m) => [m.item, m.usage]),
      );
    }

    for (const tbl of mod.tables) {
      lines.push(`### ${tbl.title}`);
      renderTable(tbl.headers, tbl.rows);
    }

    if (mod.checklist.length > 0) {
      lines.push("### 操作表");
      const formatDone = (c: PlanChecklistItem) => {
        if (!c.checked) return "☐";
        if (!c.completed_at) return "☑";
        const d = new Date(c.completed_at);
        if (Number.isNaN(d.getTime())) return "☑";
        const p = (n: number) => String(n).padStart(2, "0");
        return `☑ ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
      };
      renderTable(
        ["序号", "操作", "完成 / 时间"],
        mod.checklist.map((c) => [String(c.seq), c.action, formatDone(c)]),
      );
    }

    for (const sc of mod.special_cases || []) {
      lines.push(`### ${sc.title}`);
      renderTable(sc.headers, sc.rows);
    }

    if (mod.notes.length > 0) {
      lines.push("### 注意事项");
      renderTable(
        ["序号", "短句提醒"],
        mod.notes.map((n, i) => [String(i + 1), n]),
      );
    }

    lines.push("---");
    lines.push("");
  }

  if (plan.references && plan.references.length > 0) {
    lines.push("## 参考依据");
    renderTable(
      ["编号", "来源与适用边界"],
      plan.references.map((r) => [r.id, r.source]),
    );
  }

  return lines.join("\n");
}
