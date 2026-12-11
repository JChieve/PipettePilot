import { createCanvas } from "@napi-rs/canvas";
import { type ExperimentPlan, type ExperimentPlanRecord, inferDurationSecFromAction } from "../types/plan.js";

export type DeviceProfileId = "oled_128x64";

export interface DeviceCardMeta {
  index: number;
  kind: "title" | "table" | "step" | "note";
  module_code: string;
  /** 仅 kind === "step" 时有值，对应操作表序号 */
  seq: number;
  /** 顶部 16px 原生状态栏显示的纯 ASCII 短标签，如 "01 2/7" 或 "01 TBL" */
  badge: string;
  /** 倒计时秒数（>0 时 ESP32 激活倒计时模式） */
  duration_sec: number;
  /** 当前是否已勾选完成 */
  checked: boolean;
  /** 是否属于安全警示/注意类卡片（触发 ESP32 警示灯） */
  warning: boolean;
  /** 可读文本预览（用于调试和日志） */
  text_lines: string[];
}

export interface CompiledDeviceCard extends DeviceCardMeta {
  /** 128×48 1-bit 水平 MSB 位图（固定 768 字节，可直接传给 Adafruit_SSD1306 drawBitmap） */
  bitmap: Uint8Array;
}

export interface CompiledDeviceBundle {
  plan_id: string;
  title: string;
  status: string;
  updated_at: string;
  profile: DeviceProfileId;
  screen_width: number;
  screen_height: number;
  header_height: number;
  content_width: number;
  content_height: number;
  bytes_per_frame: number;
  cards: CompiledDeviceCard[];
}

const OLED_W = 128;
const OLED_HEADER_H = 16;
const OLED_CONTENT_H = 48; // 128 * 48 / 8 = 768 bytes per frame
const BYTES_PER_FRAME = (OLED_W * OLED_CONTENT_H) / 8;

const FONT_STACK = '12px SimSun, "Microsoft YaHei", "Noto Sans CJK SC", "PingFang SC", sans-serif';
const FONT_SMALL = '11px SimSun, "Microsoft YaHei", "Noto Sans CJK SC", "PingFang SC", sans-serif';

/**
 * 将中文/ASCII 文本按 128px 像素宽度精确折行（最多 3 行，每行 15px 高度，完美适配 128×48）
 */
function wrapTextByPixelWidth(
  ctx: ReturnType<ReturnType<typeof createCanvas>["getContext"]>,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const lines: string[] = [];
  let current = "";

  for (const ch of clean) {
    const candidate = current + ch;
    if (ctx.measureText(candidate).width > maxWidth && current.length > 0) {
      lines.push(current);
      current = ch;
      if (lines.length === maxLines) {
        // 超出最大行数时在末行末尾加省略号
        let last = lines[maxLines - 1];
        while (last.length > 1 && ctx.measureText(`${last}…`).width > maxWidth) {
          last = last.slice(0, -1);
        }
        lines[maxLines - 1] = `${last}…`;
        return lines;
      }
    } else {
      current = candidate;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

/**
 * 把最多 3 行文字渲染为 128×48 的 1-bit 水平 MSB 位图（768 字节）
 * 位序与 Adafruit_GFX::drawBitmap(x, y, bitmap, w, h, color) 100% 一致：
 * 每行 16 字节（128 bit），bit7 为最左像素。
 */
export function renderLinesToOledBitmap(lines: string[], options?: { invertFirstLine?: boolean; compact?: boolean }): Uint8Array {
  const canvas = createCanvas(OLED_W, OLED_CONTENT_H);
  const ctx = canvas.getContext("2d");

  ctx.fillStyle = "#000000";
  ctx.fillRect(0, 0, OLED_W, OLED_CONTENT_H);
  ctx.textBaseline = "top";
  ctx.font = options?.compact ? FONT_SMALL : FONT_STACK;

  const lineHeight = options?.compact ? 15 : 16;

  lines.slice(0, 3).forEach((line, idx) => {
    const y = idx * lineHeight + 1;
    if (idx === 0 && options?.invertFirstLine) {
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, OLED_W, 15);
      ctx.fillStyle = "#000000";
      ctx.fillText(line, 2, y);
    } else {
      ctx.fillStyle = "#ffffff";
      ctx.fillText(line, 1, y);
    }
  });

  const rgba = ctx.getImageData(0, 0, OLED_W, OLED_CONTENT_H).data;
  const out = new Uint8Array(BYTES_PER_FRAME);
  const rowBytes = OLED_W / 8; // 16

  for (let y = 0; y < OLED_CONTENT_H; y++) {
    for (let x = 0; x < OLED_W; x++) {
      const pIdx = (y * OLED_W + x) * 4;
      // 使用较高亮度阈值保留清晰锐利的 12px 汉字笔画
      const lum = rgba[pIdx];
      if (lum >= 115) {
        const byteIndex = y * rowBytes + (x >> 3);
        out[byteIndex] |= 0x80 >> (x & 7);
      }
    }
  }
  return out;
}

/**
 * 将完整的 ExperimentPlan 编译为适合 0.96" 128×64 OLED 逐页浏览与勾选的卡片包
 */
export function compilePlanForOled(record: ExperimentPlanRecord): CompiledDeviceBundle {
  const plan: ExperimentPlan = record.plan;
  const measureCanvas = createCanvas(OLED_W, OLED_CONTENT_H);
  const mctx = measureCanvas.getContext("2d");
  mctx.font = FONT_STACK;

  const cards: CompiledDeviceCard[] = [];
  let index = 0;

  // 封面总览卡
  const coverLines = [
    ...wrapTextByPixelWidth(mctx, plan.title, OLED_W - 4, 2),
    ...(plan.subtitle ? wrapTextByPixelWidth(mctx, plan.subtitle, OLED_W - 4, 1) : [`共 ${plan.modules.length} 页计划`]),
  ].slice(0, 3);
  cards.push({
    index: index++,
    kind: "title",
    module_code: "00",
    seq: 0,
    badge: `PLAN ${plan.modules.length}P`,
    duration_sec: 0,
    checked: record.status === "approved",
    warning: record.status !== "approved",
    text_lines: coverLines,
    bitmap: renderLinesToOledBitmap(coverLines),
  });

  for (const mod of plan.modules) {
    // 1. 模块配方/分装精简表（每 2 行数据 + 1 行反白表头，拆为若干小屏卡片）
    for (const tbl of mod.tables) {
      if (tbl.rows.length === 0) continue;
      const titleShort = wrapTextByPixelWidth(mctx, `${mod.code} ${tbl.title}`, OLED_W - 4, 1)[0] || tbl.title;
      const compactRows = tbl.rows.map((row) => {
        // 浓缩表格行：首列名称 + 关键体积列（适配 128px 宽度）
        if (row.length >= 4) return `${row[0]}:${row[2]}|${row[3].replace(/^各\s*/, "")}`;
        if (row.length === 3) return `${row[0]} ${row[1]} (${row[2]})`;
        return row.join(" ");
      });

      for (let i = 0; i < compactRows.length; i += 2) {
        mctx.font = FONT_SMALL;
        const r1 = wrapTextByPixelWidth(mctx, compactRows[i], OLED_W - 2, 1)[0] || "";
        const r2 = compactRows[i + 1] ? wrapTextByPixelWidth(mctx, compactRows[i + 1], OLED_W - 2, 1)[0] || "" : "";
        const lines = [titleShort, r1, r2].filter(Boolean);
        cards.push({
          index: index++,
          kind: "table",
          module_code: mod.code,
          seq: 0,
          badge: `${mod.code} TBL`,
          duration_sec: 0,
          checked: false,
          warning: false,
          text_lines: lines,
          bitmap: renderLinesToOledBitmap(lines, { invertFirstLine: true, compact: true }),
        });
      }
      mctx.font = FONT_STACK;
    }

    // 2. 操作表逐条步骤卡（每条可勾选 + 携带倒计时秒数）
    const totalSteps = mod.checklist.length;
    for (const item of mod.checklist) {
      mctx.font = FONT_STACK;
      const wrapped = wrapTextByPixelWidth(mctx, item.action, OLED_W - 2, 3);
      const durationSec = item.duration_sec && item.duration_sec > 0
        ? item.duration_sec
        : inferDurationSecFromAction(item.action);
      cards.push({
        index: index++,
        kind: "step",
        module_code: mod.code,
        seq: item.seq,
        badge: `${mod.code} ${item.seq}/${totalSteps}`,
        duration_sec: durationSec,
        checked: Boolean(item.checked),
        warning: false,
        text_lines: wrapped,
        bitmap: renderLinesToOledBitmap(wrapped),
      });
    }

    // 3. 模块注意事项卡（取前 2 条最关键提醒）
    if (mod.notes.length > 0) {
      const noteHeader = `注意 · ${mod.code} ${mod.title}`;
      const headLine = wrapTextByPixelWidth(mctx, noteHeader, OLED_W - 4, 1)[0] || "注意事项";
      const bodyLines = wrapTextByPixelWidth(mctx, mod.notes[0], OLED_W - 2, 2);
      const lines = [headLine, ...bodyLines].slice(0, 3);
      cards.push({
        index: index++,
        kind: "note",
        module_code: mod.code,
        seq: 0,
        badge: `${mod.code} WARN`,
        duration_sec: 0,
        checked: false,
        warning: true,
        text_lines: lines,
        bitmap: renderLinesToOledBitmap(lines, { invertFirstLine: true }),
      });
    }
  }

  return {
    plan_id: plan.plan_id,
    title: plan.title,
    status: record.status,
    updated_at: record.updated_at,
    profile: "oled_128x64",
    screen_width: OLED_W,
    screen_height: OLED_HEADER_H + OLED_CONTENT_H,
    header_height: OLED_HEADER_H,
    content_width: OLED_W,
    content_height: OLED_CONTENT_H,
    bytes_per_frame: BYTES_PER_FRAME,
    cards,
  };
}
