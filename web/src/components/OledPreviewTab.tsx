import { useEffect, useRef, useState } from "react";
import { api, formatMMSS } from "../lib/api";
import type { DeviceStatus } from "../lib/store";
import { useToast } from "./Toasts";

interface PreviewCard {
  index: number;
  kind: "title" | "table" | "step" | "note";
  module_code: string;
  seq: number;
  badge: string;
  duration_sec: number;
  checked: boolean;
  warning: boolean;
  text_lines: string[];
  bitmap_b64: string;
}

interface PreviewBundle {
  plan_id: string;
  title: string;
  status: string;
  screen_width: number;
  screen_height: number;
  header_height: number;
  content_width: number;
  content_height: number;
  bytes_per_frame: number;
  cards: PreviewCard[];
}

function decodeBase64Bytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function OledPreviewTab({
  planId,
  updatedAt,
  deviceStatus,
  onPush,
}: {
  planId: string;
  updatedAt: string;
  deviceStatus: DeviceStatus | null;
  onPush: () => void;
}) {
  const toast = useToast();
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [bundle, setBundle] = useState<PreviewBundle | null>(null);
  const [lanUrls, setLanUrls] = useState<string[]>([]);
  const [idx, setIdx] = useState(0);
  const [dualColor, setDualColor] = useState(true);
  const [remaining, setRemaining] = useState<number | null>(null);
  const [running, setRunning] = useState(false);

  useEffect(() => {
    api<PreviewBundle>(`/api/device/preview/${encodeURIComponent(planId)}`)
      .then((res) => {
        setBundle(res);
        setIdx((prev) => Math.min(prev, Math.max(0, res.cards.length - 1)));
      })
      .catch((err) => toast((err as Error).message, "error"));

    api<{ lan_urls: string[] }>("/api/device/lan-info")
      .then((res) => setLanUrls(res.lan_urls || []))
      .catch(() => {});
  }, [planId, updatedAt, toast]);

  const card = bundle?.cards[idx] ?? null;

  useEffect(() => {
    setRunning(false);
    setRemaining(card && card.duration_sec > 0 ? card.duration_sec : null);
  }, [idx, card?.duration_sec]);

  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => {
      setRemaining((prev) => {
        if (prev === null || prev <= 1) {
          setRunning(false);
          toast("⏰ 倒计时结束（真机将蜂鸣并闪烁 GPIO13 LED）", "success");
          return 0;
        }
        return prev - 1;
      });
    }, 1000);
    return () => clearInterval(t);
  }, [running, toast]);

  // 逐像素绘制 128×64 SSD1306 画面（顶部 16px 原生状态栏 + 下部 48px 1-bit 上位机位图）
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !card) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const scale = 3; // 128×64 -> 384×192
    const topColor = dualColor ? "#fbbf24" : "#f8fafc";
    const bodyColor = dualColor ? "#38bdf8" : "#f8fafc";

    ctx.fillStyle = "#04060a";
    ctx.fillRect(0, 0, 128 * scale, 64 * scale);

    // 1. 顶部 16px：模拟 ESP32-C3 原生状态栏
    ctx.fillStyle = topColor;
    ctx.font = `bold ${10 * scale}px Consolas, monospace`;
    ctx.textBaseline = "top";
    ctx.fillText(card.badge, 2 * scale, 2 * scale);

    const rightText =
      remaining !== null
        ? formatMMSS(remaining)
        : card.kind === "step"
          ? card.checked
            ? "[DONE]"
            : "[TODO]"
          : card.warning
            ? "WARN"
            : `${idx + 1}/${bundle?.cards.length ?? 1}`;

    const rightWidth = ctx.measureText(rightText).width;
    ctx.fillText(rightText, 126 * scale - rightWidth, 2 * scale);

    // 15px 处分隔线
    ctx.fillRect(0, 15 * scale, 128 * scale, scale);

    // 2. 下部 128×48：逐位解码 768 字节 1-bit 水平 MSB 位图
    const bytes = decodeBase64Bytes(card.bitmap_b64);
    ctx.fillStyle = bodyColor;
    for (let y = 0; y < 48; y++) {
      for (let x = 0; x < 128; x++) {
        const b = bytes[y * 16 + (x >> 3)];
        if (b & (0x80 >> (x & 7))) {
          ctx.fillRect(x * scale, (16 + y) * scale, scale, scale);
        }
      }
    }
  }, [card, dualColor, remaining, idx, bundle?.cards.length]);

  const syncCheck = async () => {
    if (!bundle || !card || card.kind !== "step") return;
    try {
      await api("/api/device/sync", {
        plan_id: bundle.plan_id,
        module_code: card.module_code,
        seq: card.seq,
        checked: !card.checked,
        event_type: "check",
        device_id: "web-oled-preview",
      });
      toast(card.checked ? "已取消勾选（已同步至 A4 手册）" : "☑ 已勾选并同步至 A4 手册", "success");
    } catch (err) {
      toast((err as Error).message, "error");
    }
  };

  if (!bundle || !card) {
    return <div className="sidebar-empty">正在编译 128×64 1-bit 位图…</div>;
  }

  const totalKb = ((bundle.cards.length * bundle.bytes_per_frame) / 1024).toFixed(1);
  const hostUrl = lanUrls[0] || `http://你的电脑IP:3000`;

  return (
    <div className="oled-wrap">
      <div className="oled-bezel">
        <div className="oled-bezel-top">
          <span>0.96&quot; SSD1306 · 128×64 I2C</span>
          <button type="button" className="oled-mode-btn" onClick={() => setDualColor((v) => !v)}>
            {dualColor ? "黄蓝双色" : "纯白单色"}
          </button>
        </div>
        <canvas ref={canvasRef} width={384} height={192} className="oled-canvas" />
        <div className="oled-controls">
          <button
            type="button"
            className="ghost-btn"
            disabled={idx === 0}
            onClick={() => setIdx((i) => Math.max(0, i - 1))}
          >
            ◀ 上一帧
          </button>
          {card.kind === "step" ? (
            <button type="button" className="primary-btn oled-action" onClick={syncCheck}>
              {card.checked ? "撤销勾选" : "☑ 勾选并同步"}
            </button>
          ) : (
            <span className="oled-counter">
              {idx + 1} / {bundle.cards.length}
            </span>
          )}
          <button
            type="button"
            className="ghost-btn"
            disabled={idx >= bundle.cards.length - 1}
            onClick={() => setIdx((i) => Math.min(bundle.cards.length - 1, i + 1))}
          >
            下一帧 ▶
          </button>
        </div>
        {card.duration_sec > 0 && (
          <div className="oled-timer-bar">
            <span>步骤内置倒计时：{formatMMSS(card.duration_sec)}</span>
            <button type="button" className="ghost-btn" onClick={() => setRunning((r) => !r)}>
              {running ? "⏸ 暂停" : "▶ 启停计时"}
            </button>
          </div>
        )}
      </div>

      <div className="oled-info-card">
        <div className="oled-info-head">
          <div className="oled-info-title">
            {deviceStatus?.online ? (
              <span className="device-online-pill">🟢 ESP32-C3 在线 · {deviceStatus.ip}</span>
            ) : (
              <span>合宙 ESP32-C3 联调状态（等待心跳）</span>
            )}
          </div>
          <button type="button" className="ghost-btn" onClick={onPush}>
            📲 推送到真机
          </button>
        </div>
        {deviceStatus?.online && (
          <div className="oled-info-row">
            <span>真机实时进度</span>
            <code>
              第 {(deviceStatus.current_index ?? 0) + 1} 帧 · RSSI {deviceStatus.rssi} dBm
            </code>
          </div>
        )}
        <div className="oled-info-row">
          <span>位图包体积</span>
          <code>
            {bundle.cards.length} 帧 × 768 B = {totalKb} KB
          </code>
        </div>
        <div className="oled-info-row">
          <span>上位机地址</span>
          <button
            type="button"
            className="oled-copy-url"
            onClick={async () => {
              await navigator.clipboard.writeText(hostUrl);
              toast("已复制上位机局域网地址", "success");
            }}
          >
            <code>{hostUrl}</code> 📋
          </button>
        </div>
        <div className="oled-info-row">
          <span>I2C 接线</span>
          <code>SDA=GPIO4 · SCL=GPIO5 · 3.3V · GND</code>
        </div>
        <div className="oled-info-row">
          <span>按键复用</span>
          <code>板载 BOOT(GPIO9)：短按勾选/下一帧 · 长按计时/同步</code>
        </div>
        <div className="oled-info-row">
          <span>固件路径</span>
          <code>firmware/esp32c3-oled/</code>
        </div>
      </div>
    </div>
  );
}
