import type { ElnRecord, ExecutionEvent, Protocol } from "../types/protocol.js";

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

function formatDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function formatDurationSec(sec: number): string {
  const total = Math.max(0, Math.round(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  if (m === 0) return `${s}s`;
  return `${m}m ${String(s).padStart(2, "0")}s`;
}

export interface GenerateElnOptions {
  operator?: string;
  notes?: string;
}

/**
 * 根据实验方案与 ESP32 回传的时间戳事件，自动生成标准 Markdown 格式的 ELN（电子实验记录本）草稿
 */
export function generateElnMarkdown(
  protocol: Protocol,
  events: ExecutionEvent[],
  options: GenerateElnOptions = {},
): ElnRecord {
  const nowIso = new Date().toISOString();
  const sortedEvents = [...events].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime(),
  );

  const firstEvent = sortedEvents[0];
  const lastEvent = sortedEvents[sortedEvents.length - 1];
  const dateStr = firstEvent ? formatDate(firstEvent.timestamp) : formatDate(nowIso);

  let totalDurationText = "未开始";
  if (firstEvent && lastEvent) {
    const diffSec =
      (new Date(lastEvent.timestamp).getTime() - new Date(firstEvent.timestamp).getTime()) / 1000;
    totalDurationText = formatDurationSec(diffSec);
  }

  const anomalies = sortedEvents.filter((e) => e.event_type === "anomaly");
  const completedStepIds = new Set(
    sortedEvents.filter((e) => e.event_type === "step_complete").map((e) => e.step_id),
  );
  const isCompleted =
    sortedEvents.some((e) => e.event_type === "protocol_completed") ||
    completedStepIds.size >= protocol.steps.length;

  const lines: string[] = [];
  lines.push(`# 实验记录（ELN 草稿）— ${protocol.title}`);
  lines.push("");
  lines.push("## 1. 基本信息");
  lines.push("");
  lines.push(`| 字段 | 内容 |`);
  lines.push(`| :--- | :--- |`);
  lines.push(`| **方案编号** | \`${protocol.protocol_id}\` |`);
  lines.push(`| **实验日期** | ${dateStr} |`);
  lines.push(`| **操作人员** | ${options.operator || "未填写"} |`);
  lines.push(`| **规划引擎** | ${protocol.created_by || "Pi Agent"} |`);
  if (protocol.sample_summary) {
    lines.push(`| **样品规模** | ${protocol.sample_summary} |`);
  }
  lines.push(
    `| **执行进度** | ${completedStepIds.size} / ${protocol.steps.length} 步（${isCompleted ? "已完成" : "进行中/部分完成"}） |`,
  );
  lines.push(`| **总耗时** | ${totalDurationText} |`);
  lines.push(`| **异常标记** | ${anomalies.length} 条 |`);
  lines.push("");

  if (protocol.reagents && protocol.reagents.length > 0) {
    lines.push("## 2. 体系与配液汇总");
    lines.push("");
    lines.push("| 试剂组分 | 单样/单孔体积 | 实际配制总量（含余量） | 备注 |");
    lines.push("| :--- | :--- | :--- | :--- |");
    for (const r of protocol.reagents) {
      lines.push(`| ${r.name} | ${r.per_sample} | ${r.total_with_overage} | ${r.notes || "-"} |`);
    }
    lines.push("");
  }

  lines.push(`## ${protocol.reagents && protocol.reagents.length > 0 ? "3" : "2"}. 步骤执行时间轴`);
  lines.push("");
  lines.push("| 步骤 | 操作名称 | 核心参数 | 开始时间 | 完成时间 | 实际耗时 / 计数 | 状态 |");
  lines.push("| :---: | :--- | :--- | :---: | :---: | :--- | :---: |");

  for (const step of protocol.steps) {
    const stepEvents = sortedEvents.filter((e) => e.step_id === step.step_id);
    const enterEvt =
      stepEvents.find((e) => e.event_type === "timer_start") ||
      stepEvents.find((e) => e.event_type === "step_enter") ||
      stepEvents.find((e) => e.event_type === "repeat_tick");
    const completeEvt = [...stepEvents]
      .reverse()
      .find((e) => e.event_type === "step_complete");
    const timerDoneEvt = [...stepEvents]
      .reverse()
      .find((e) => e.event_type === "timer_done");
    const repeatEvts = stepEvents.filter((e) => e.event_type === "repeat_tick");
    const hasAnomaly = stepEvents.some((e) => e.event_type === "anomaly");

    const startTime = enterEvt ? formatClock(enterEvt.timestamp) : "-";
    const endTime = completeEvt
      ? formatClock(completeEvt.timestamp)
      : timerDoneEvt
        ? formatClock(timerDoneEvt.timestamp)
        : "-";

    let metricParts: string[] = [];
    if (enterEvt && (completeEvt || timerDoneEvt)) {
      const endIso = (completeEvt || timerDoneEvt)!.timestamp;
      const elapsed =
        (new Date(endIso).getTime() - new Date(enterEvt.timestamp).getTime()) / 1000;
      const planned = step.duration_sec > 0 ? ` / 计划 ${formatDurationSec(step.duration_sec)}` : "";
      metricParts.push(`${formatDurationSec(elapsed)}${planned}`);
    } else if (step.duration_sec > 0) {
      metricParts.push(`计划 ${formatDurationSec(step.duration_sec)}`);
    }

    if (step.repeat_count > 1) {
      const maxRep = repeatEvts.reduce((acc, e) => Math.max(acc, e.repeat_current || 0), 0);
      const shownRep = completeEvt ? step.repeat_count : maxRep;
      metricParts.push(`计数 ${shownRep}/${step.repeat_count}`);
    }

    const statusBadge = hasAnomaly
      ? "⚠️ 含异常"
      : completeEvt
        ? "✅ 完成"
        : enterEvt
          ? "⏳ 进行中"
          : "⬜ 未执行";

    lines.push(
      `| ${step.step_id} | ${step.title} | ${step.highlight} | ${startTime} | ${endTime} | ${metricParts.join(" · ") || "-"} | ${statusBadge} |`,
    );
  }
  lines.push("");

  // 关键时间节点摘要（类似 README 示例：14:02 加入胰酶 -> 14:04 终止消化）
  const timelineHighlights = sortedEvents.filter((e) =>
    ["protocol_started", "timer_start", "timer_done", "step_complete", "anomaly", "protocol_completed"].includes(
      e.event_type,
    ),
  );
  if (timelineHighlights.length > 0) {
    lines.push("### 关键时间节点流水");
    lines.push("");
    for (const evt of timelineHighlights) {
      const time = formatClock(evt.timestamp);
      const stepLabel = evt.step_id > 0 ? `[步骤 ${evt.step_id}${evt.step_title ? ` · ${evt.step_title}` : ""}] ` : "";
      const detail = evt.detail ? ` — ${evt.detail}` : "";
      lines.push(`- \`${time}\` ${stepLabel}**${translateEventType(evt.event_type)}**${detail}`);
    }
    lines.push("");
  }

  const nextSection = protocol.reagents && protocol.reagents.length > 0 ? 4 : 3;
  lines.push(`## ${nextSection}. 异常记录与排障建议`);
  lines.push("");
  if (anomalies.length === 0) {
    lines.push("本次实验过程无异常标记。");
  } else {
    for (const a of anomalies) {
      lines.push(
        `- **${formatClock(a.timestamp)} | 步骤 ${a.step_id}（${a.step_title || ""}）**：${a.detail || "操作员按下异常标记键"}`,
      );
      if (a.agent_advice) {
        lines.push(`  - *Pi Agent 排障建议*：${a.agent_advice.replace(/\n+/g, " ")}`);
      }
    }
  }
  lines.push("");

  if (options.notes && options.notes.trim()) {
    lines.push(`## ${nextSection + 1}. 补充备注`);
    lines.push("");
    lines.push(options.notes.trim());
    lines.push("");
  }

  lines.push("---");
  lines.push(`*由 PipettePilot Pi Agent 自动生成于 ${formatDate(nowIso)} ${formatClock(nowIso)}，请实验人员复核后归档至正式 ELN。*`);

  return {
    protocol_id: protocol.protocol_id,
    title: protocol.title,
    generated_at: nowIso,
    markdown: lines.join("\n"),
  };
}

function translateEventType(type: ExecutionEvent["event_type"]): string {
  const map: Record<ExecutionEvent["event_type"], string> = {
    protocol_started: "开始实验",
    step_enter: "进入步骤",
    repeat_tick: "重复加样计数",
    timer_start: "启动倒计时",
    timer_done: "倒计时结束提醒",
    step_complete: "步骤完成",
    step_back: "回退上一步",
    anomaly: "异常标记",
    protocol_completed: "全部步骤完成",
  };
  return map[type] || type;
}
