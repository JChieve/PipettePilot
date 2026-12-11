import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import type { SessionStore } from "../store/session-store.js";
import type {
  ActiveTimerState,
  Esp32DeviceState,
  ExecutionEvent,
  Protocol,
  ProtocolStep,
} from "../types/protocol.js";

export type Esp32ButtonAction = "prev" | "next" | "timer" | "anomaly" | "mute";

export interface PushProtocolResult {
  success: boolean;
  target: "virtual" | "hardware";
  endpoint: string;
  message: string;
  deviceState: Esp32DeviceState;
}

/**
 * ESP32 硬件通信桥接器 + 内置虚拟超净台终端模拟器
 * - 虚拟模式：完整模拟 2.4"-3.5" 彩屏、4 个实体按键、倒计时、重复加样计数、蜂鸣器与 LED 状态
 * - 硬件模式：通过局域网 HTTP POST 将审核通过的标准 JSON 下发至真实 ESP32-S3 IP，同时接收硬件回传时间戳
 */
export class Esp32Bridge extends EventEmitter {
  private readonly store: SessionStore;
  private state: Esp32DeviceState;
  private timerInterval: NodeJS.Timeout | null = null;
  private defaultHardwareUrl: string;

  constructor(store: SessionStore, defaultHardwareUrl = "") {
    super();
    this.store = store;
    this.defaultHardwareUrl = defaultHardwareUrl.trim().replace(/\/+$/, "");
    this.state = {
      connected: true,
      mode: "virtual",
      hardware_url: this.defaultHardwareUrl || undefined,
      protocol: null,
      current_step_index: 0,
      repeat_current: 0,
      completed_steps: [],
      timer: null,
      background_timers: [],
      buzzer_active: false,
      led_color: "off",
      finished: false,
      last_updated: new Date().toISOString(),
    };
  }

  getState(): Esp32DeviceState {
    return structuredClone(this.state);
  }

  dispose(): void {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
  }

  /**
   * 将已审核通过的实验方案下发至虚拟终端或真实 ESP32 硬件
   */
  async pushProtocol(protocolId: string, hardwareUrl?: string): Promise<PushProtocolResult> {
    const draft = this.store.getDraft(protocolId);
    if (!draft) {
      throw new Error(`未找到实验方案: ${protocolId}`);
    }
    // 核心安全防线（README 第 2 & 6 节）：严禁未人工审核的方案下发至超净台硬件！
    if (draft.status !== "approved" && draft.status !== "pushed" && draft.status !== "running") {
      throw new Error(
        `安全拦截：方案「${draft.protocol.title}」当前状态为 ${draft.status}，必须先经人工审核确认（approved）后才允许下发至 ESP32！`,
      );
    }

    const targetUrl = (hardwareUrl ?? "").trim().replace(/\/+$/, "");
    if (targetUrl) {
      // 真实硬件 HTTP POST 下发
      const endpoint = `${targetUrl}/api/protocol`;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 6000);
      try {
        const resp = await fetch(endpoint, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(draft.protocol),
          signal: controller.signal,
        });
        if (!resp.ok) {
          const errText = await resp.text().catch(() => "");
          throw new Error(`ESP32 返回 HTTP ${resp.status}: ${errText || resp.statusText}`);
        }
      } finally {
        clearTimeout(timeout);
      }

      this.loadProtocolIntoState(draft.protocol, "hardware", targetUrl);
      this.store.markPushed(protocolId, `ESP32 Hardware (${targetUrl})`);
      return {
        success: true,
        target: "hardware",
        endpoint,
        message: `已将审核通过的方案推送至真实 ESP32 (${endpoint})`,
        deviceState: this.getState(),
      };
    }

    // 虚拟 ESP32 终端下发
    this.loadProtocolIntoState(draft.protocol, "virtual");
    this.store.markPushed(protocolId, "Virtual ESP32-S3 Simulator");
    return {
      success: true,
      target: "virtual",
      endpoint: "virtual://esp32-s3-simulator",
      message: `已下发至虚拟 ESP32-S3 超净台终端，共 ${draft.protocol.steps.length} 步`,
      deviceState: this.getState(),
    };
  }

  private loadProtocolIntoState(
    protocol: Protocol,
    mode: "virtual" | "hardware",
    hardwareUrl?: string,
  ): void {
    this.store.clearEvents(protocol.protocol_id);
    const firstStep = protocol.steps[0] || null;
    this.state = {
      connected: true,
      mode,
      hardware_url: hardwareUrl || this.defaultHardwareUrl || undefined,
      protocol: structuredClone(protocol),
      current_step_index: 0,
      repeat_current: 0,
      completed_steps: [],
      timer: firstStep && firstStep.duration_sec > 0 ? this.createTimerForStep(firstStep) : null,
      background_timers: [],
      buzzer_active: false,
      buzzer_reason: undefined,
      led_color: firstStep && firstStep.warning ? "amber" : "cyan",
      finished: false,
      last_updated: new Date().toISOString(),
    };

    this.record(protocol.protocol_id, 0, undefined, "protocol_started", `下发方案「${protocol.title}」`);
    if (firstStep) {
      this.record(
        protocol.protocol_id,
        firstStep.step_id,
        firstStep.title,
        "step_enter",
        `进入第 1 步：${firstStep.title}`,
      );
    }

    this.ensureTickLoop();
    this.emitState();
  }

  /**
   * 模拟超净台物理按键交互（戴手套大按键：上一步 / 下一步 / 计时或计数 / 标记异常 / 消音）
   */
  pressButton(action: Esp32ButtonAction, note?: string): {
    state: Esp32DeviceState;
    event?: ExecutionEvent;
  } {
    const protocol = this.state.protocol;
    if (!protocol || protocol.steps.length === 0) {
      throw new Error("ESP32 终端当前无正在执行的实验方案，请先审核并下发方案");
    }

    const currentStep = protocol.steps[this.state.current_step_index];
    if (!currentStep) {
      throw new Error("当前步骤索引越界");
    }

    let recordedEvent: ExecutionEvent | undefined;

    if (action === "mute") {
      this.state.buzzer_active = false;
      this.state.buzzer_reason = undefined;
      this.updateLedForStep(currentStep);
      this.emitState();
      return { state: this.getState() };
    }

    // 按任意功能键先关闭当前蜂鸣器报警
    if (this.state.buzzer_active) {
      this.state.buzzer_active = false;
      this.state.buzzer_reason = undefined;
    }

    if (action === "anomaly") {
      this.state.led_color = "red";
      this.state.buzzer_active = true;
      this.state.buzzer_reason = note || `步骤 ${currentStep.step_id} 标记异常`;
      recordedEvent = this.record(
        protocol.protocol_id,
        currentStep.step_id,
        currentStep.title,
        "anomaly",
        note || "操作员按下异常/求助键",
      );
      this.emitState();
      return { state: this.getState(), event: recordedEvent };
    }

    if (action === "prev") {
      if (this.state.current_step_index > 0) {
        this.stashRunningTimerToBackground();
        this.state.current_step_index -= 1;
        this.state.finished = false;
        const prevStep = protocol.steps[this.state.current_step_index];
        this.enterStep(prevStep, true);
        recordedEvent = this.record(
          protocol.protocol_id,
          prevStep.step_id,
          prevStep.title,
          "step_back",
          `回退至第 ${prevStep.step_id} 步：${prevStep.title}`,
        );
      }
      this.emitState();
      return { state: this.getState(), event: recordedEvent };
    }

    if (action === "timer") {
      // 智能多功能键：有倒计时时启停倒计时；多孔/多管重复加样时执行计数 +1
      if (currentStep.duration_sec > 0 && this.state.timer) {
        if (this.state.timer.status === "idle" || this.state.timer.status === "paused") {
          this.state.timer.status = "running";
          this.state.timer.started_at = this.state.timer.started_at || new Date().toISOString();
          this.state.led_color = "green";
          recordedEvent = this.record(
            protocol.protocol_id,
            currentStep.step_id,
            currentStep.title,
            "timer_start",
            `启动倒计时 ${currentStep.duration_sec}s（剩余 ${this.state.timer.remaining_sec}s）`,
            { planned_sec: currentStep.duration_sec },
          );
        } else if (this.state.timer.status === "running") {
          this.state.timer.status = "paused";
          this.state.led_color = "amber";
        } else if (this.state.timer.status === "finished") {
          // 倒计时完成后再按直接进入下一步
          return this.advanceStep(protocol, currentStep);
        }
        this.emitState();
        return { state: this.getState(), event: recordedEvent };
      }

      if (currentStep.repeat_count > 1) {
        if (this.state.repeat_current < currentStep.repeat_count) {
          this.state.repeat_current += 1;
          recordedEvent = this.record(
            protocol.protocol_id,
            currentStep.step_id,
            currentStep.title,
            "repeat_tick",
            `完成第 ${this.state.repeat_current}/${currentStep.repeat_count} 次加样`,
            {
              repeat_current: this.state.repeat_current,
              repeat_total: currentStep.repeat_count,
            },
          );
          if (this.state.repeat_current >= currentStep.repeat_count) {
            this.state.led_color = "green";
          }
          this.emitState();
          return { state: this.getState(), event: recordedEvent };
        }
        return this.advanceStep(protocol, currentStep);
      }

      // 普通无计时无重复步骤，按 timer/confirm 键等同于完成并进入下一步
      return this.advanceStep(protocol, currentStep);
    }

    if (action === "next") {
      // 对于计时步骤：若尚未开始倒计时，第一次按确认键可自动启动倒计时（符合 README 3.3：按下确认键自动启动倒计时）
      if (
        currentStep.type === "timer" &&
        currentStep.duration_sec > 0 &&
        this.state.timer &&
        this.state.timer.status === "idle"
      ) {
        return this.pressButton("timer");
      }
      return this.advanceStep(protocol, currentStep);
    }

    this.emitState();
    return { state: this.getState() };
  }

  /**
   * 接收真实 ESP32 通过 Wi-Fi HTTP POST 回传的时间戳事件
   */
  ingestHardwareEvent(payload: Partial<ExecutionEvent>): ExecutionEvent {
    const protocolId =
      payload.protocol_id ||
      this.state.protocol?.protocol_id ||
      this.store.getActiveDraft()?.protocol.protocol_id;
    if (!protocolId) {
      throw new Error("缺少 protocol_id 且当前无活动方案");
    }

    const event: ExecutionEvent = {
      event_id: payload.event_id || randomUUID(),
      protocol_id: protocolId,
      step_id: payload.step_id ?? 0,
      step_title: payload.step_title,
      event_type: payload.event_type || "step_complete",
      timestamp: payload.timestamp || new Date().toISOString(),
      detail: payload.detail,
      repeat_current: payload.repeat_current,
      repeat_total: payload.repeat_total,
      elapsed_sec: payload.elapsed_sec,
      planned_sec: payload.planned_sec,
    };

    const saved = this.store.recordEvent(event);
    // 同步更新镜像状态，便于上位机界面实时观察真机进度
    if (this.state.protocol && this.state.protocol.protocol_id === protocolId && event.step_id > 0) {
      const idx = this.state.protocol.steps.findIndex((s) => s.step_id === event.step_id);
      if (idx >= 0) {
        this.state.current_step_index = idx;
      }
      if (event.event_type === "step_complete" && !this.state.completed_steps.includes(event.step_id)) {
        this.state.completed_steps.push(event.step_id);
      }
      if (event.event_type === "protocol_completed") {
        this.state.finished = true;
        this.state.led_color = "green";
      }
      this.emitState();
    }
    return saved;
  }

  private advanceStep(
    protocol: Protocol,
    currentStep: ProtocolStep,
  ): { state: Esp32DeviceState; event?: ExecutionEvent } {
    this.stashRunningTimerToBackground();

    if (!this.state.completed_steps.includes(currentStep.step_id)) {
      this.state.completed_steps.push(currentStep.step_id);
    }

    const completeDetail =
      currentStep.repeat_count > 1
        ? `完成步骤（计数 ${Math.max(this.state.repeat_current, currentStep.repeat_count)}/${currentStep.repeat_count}）`
        : `完成步骤：${currentStep.title}`;

    const completeEvent = this.record(
      protocol.protocol_id,
      currentStep.step_id,
      currentStep.title,
      "step_complete",
      completeDetail,
    );

    if (this.state.current_step_index < protocol.steps.length - 1) {
      this.state.current_step_index += 1;
      const nextStep = protocol.steps[this.state.current_step_index];
      this.enterStep(nextStep, false);
      this.record(
        protocol.protocol_id,
        nextStep.step_id,
        nextStep.title,
        "step_enter",
        `进入第 ${nextStep.step_id} 步：${nextStep.title}`,
      );
    } else {
      this.state.finished = true;
      this.state.timer = null;
      this.state.led_color = "green";
      this.state.buzzer_active = true;
      this.state.buzzer_reason = "全部实验步骤已完成！可生成 ELN 记录";
      this.record(
        protocol.protocol_id,
        currentStep.step_id,
        currentStep.title,
        "protocol_completed",
        `实验「${protocol.title}」全部 ${protocol.steps.length} 步已完成`,
      );
    }

    this.emitState();
    return { state: this.getState(), event: completeEvent };
  }

  private enterStep(step: ProtocolStep, isBack: boolean): void {
    this.state.repeat_current = 0;
    // 若该步骤在后台计时器中运行，恢复到主屏
    const bgIdx = this.state.background_timers.findIndex((t) => t.step_id === step.step_id);
    if (bgIdx >= 0) {
      this.state.timer = this.state.background_timers.splice(bgIdx, 1)[0];
    } else {
      this.state.timer = step.duration_sec > 0 ? this.createTimerForStep(step) : null;
    }
    if (!isBack) {
      this.updateLedForStep(step);
    }
  }

  private stashRunningTimerToBackground(): void {
    if (this.state.timer && this.state.timer.status === "running") {
      const existing = this.state.background_timers.findIndex(
        (t) => t.step_id === this.state.timer!.step_id,
      );
      if (existing >= 0) {
        this.state.background_timers[existing] = this.state.timer;
      } else {
        this.state.background_timers.push(this.state.timer);
      }
    }
  }

  private createTimerForStep(step: ProtocolStep): ActiveTimerState {
    return {
      step_id: step.step_id,
      step_title: step.title,
      duration_sec: step.duration_sec,
      remaining_sec: step.duration_sec,
      status: "idle",
    };
  }

  private updateLedForStep(step: ProtocolStep): void {
    if (this.state.finished) {
      this.state.led_color = "green";
    } else if (step.warning && step.warning.trim().length > 0) {
      this.state.led_color = "amber";
    } else {
      this.state.led_color = "cyan";
    }
  }

  private ensureTickLoop(): void {
    if (this.timerInterval) return;
    this.timerInterval = setInterval(() => this.tickTimers(), 1000);
    if (typeof this.timerInterval.unref === "function") {
      this.timerInterval.unref();
    }
  }

  private tickTimers(): void {
    let changed = false;
    const protocolId = this.state.protocol?.protocol_id;

    const tickOne = (timer: ActiveTimerState, isBackground: boolean) => {
      if (timer.status !== "running") return;
      changed = true;
      timer.remaining_sec = Math.max(0, timer.remaining_sec - 1);
      if (timer.remaining_sec === 0) {
        timer.status = "finished";
        timer.finished_at = new Date().toISOString();
        this.state.buzzer_active = true;
        this.state.buzzer_reason = `${isBackground ? "[后台计时] " : ""}步骤 ${timer.step_id}「${timer.step_title}」倒计时结束！`;
        this.state.led_color = "red";
        if (protocolId) {
          this.record(
            protocolId,
            timer.step_id,
            timer.step_title,
            "timer_done",
            `倒计时结束（计划 ${timer.duration_sec}s）`,
            { planned_sec: timer.duration_sec, elapsed_sec: timer.duration_sec },
          );
        }
      }
    };

    if (this.state.timer) {
      tickOne(this.state.timer, false);
    }
    for (const bg of this.state.background_timers) {
      tickOne(bg, true);
    }

    if (changed) {
      this.emitState();
    }
  }

  private record(
    protocolId: string,
    stepId: number,
    stepTitle: string | undefined,
    eventType: ExecutionEvent["event_type"],
    detail?: string,
    extra: Partial<ExecutionEvent> = {},
  ): ExecutionEvent {
    return this.store.recordEvent({
      event_id: randomUUID(),
      protocol_id: protocolId,
      step_id: stepId,
      step_title: stepTitle,
      event_type: eventType,
      timestamp: new Date().toISOString(),
      detail,
      ...extra,
    });
  }

  private emitState(): void {
    this.state.last_updated = new Date().toISOString();
    this.emit("state_changed", this.getState());
  }
}
