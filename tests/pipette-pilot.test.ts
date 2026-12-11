import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { PipettePilotAgent } from "../src/agent/pipette-agent.js";
import { createPipettePilotApp, type AppInstance } from "../src/server.js";
import { SessionStore } from "../src/store/session-store.js";
import {
  calculateCentrifugeRcf,
  calculateDilution,
  calculateMolarityRecipe,
  calculateOligoResuspension,
  calculateReagentMix,
} from "../src/tools/lab-math.js";
import { renderExperimentPlanMarkdown } from "../src/types/plan.js";

function createTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "pipette-pilot-test-"));
}

describe("Lab Math Engine (确定性生物实验计算)", () => {
  it("calculates Oligo resuspension and A/B split matching SOP page 1 exactly", () => {
    const res = calculateOligoResuspension({
      target_conc_um: 100,
      aliquot_count: 2,
      oligos: [
        { name: "P1-SH", nmol: 3.75 },
        { name: "P2-SH", nmol: 3.69 },
        { name: "P3-SH", nmol: 4.0 },
        { name: "P4-21", nmol: 2.58 },
      ],
    });
    expect(res.rows[0].water_formatted).toBe("37.50 μL");
    expect(res.rows[0].aliquot_formatted).toBe("各 18.75 μL");
    expect(res.rows[1].aliquot_formatted).toBe("各 18.45 μL");
    expect(res.rows[3].aliquot_formatted).toBe("各 12.90 μL");
  });

  it("calculates PCR mix, two-step serial dilution, molarity, and centrifuge RCF", () => {
    const mix = calculateReagentMix({
      sample_count: 10,
      overage_percent: 10,
      reaction_volume_ul: 20,
      diluent_name: "ddH2O",
      components: [{ name: "2× Master Mix", stock_x: 2, final_x: 1 }],
    });
    expect(mix.effective_reactions).toBe(11);
    expect(mix.components.find((c) => c.name === "ddH2O")?.total_ul).toBe(110);

    const tinyDil = calculateDilution({
      reagent_name: "高浓抗体",
      final_volume_ul: 200,
      dilution_factor: 1000,
    });
    expect(tinyDil.serial_dilution_suggestion).toBeDefined();

    const mol = calculateMolarityRecipe({
      solute_name: "抑制剂",
      molecular_weight_g_mol: 420,
      target_concentration: 10,
      concentration_unit: "mM",
      final_volume_ml: 2,
      solvent_name: "DMSO",
    });
    expect(mol.mass_mg).toBe(8.4);

    const rcf = calculateCentrifugeRcf({ rotor_radius_cm: 8.5, rpm: 3000 });
    expect(rcf.rcf_xg).toBe(855);
  });
});

describe("Agent Multi-Page SOP Plan & Config Sanitization", () => {
  let tmpDir = "";

  afterEach(() => {
    if (tmpDir) fs.rmSync(tmpDir, { recursive: true, force: true });
    tmpDir = "";
  });

  it("generates 5-page TDN SOP booklet, supports single-module update, and strips Bearer prefix", async () => {
    tmpDir = createTempDir();
    const store = new SessionStore(tmpDir);
    const agent = new PipettePilotAgent(store, { mode: "mock" });

    // 1. 生成 TDN 多页实验计划
    const r1 = await agent.chat("帮我生成 DNA 四面体 TDN 四链复溶组装与 8% native PAGE 验证实验计划");
    expect(r1.toolCalls.map((t) => t.toolName)).toEqual([
      "calculate_oligo_resuspension",
      "save_experiment_plan",
    ]);

    const active = store.getActivePlan()!;
    expect(active.plan.modules).toHaveLength(5);
    expect(active.plan.modules[0].code).toBe("01");
    expect(active.plan.modules[0].tables[0].rows[0][3]).toBe("各 18.75 μL");
    expect(renderExperimentPlanMarkdown(active.plan)).toContain("## 01 复溶与对半分装");

    // 2. 定向修改第 02 页
    const r2 = await agent.chat("修改第 02 页注意事项，提醒检查 pH 试纸");
    expect(r2.toolCalls.map((t) => t.toolName)).toEqual(["get_current_plan", "update_plan_module"]);
    expect(store.getActivePlan()!.plan.modules[1].notes.some((n) => n.includes("pH 试纸"))).toBe(true);

    // 3. 配置持久化并自动去除 Bearer 前缀
    agent.updateRuntimeConfig({
      mode: "mock",
      baseUrl: "https://api.minimaxi.com/v1/",
      apiKey: "Bearer sk-test-123",
      model: "MiniMax-M2.5",
    });
    const savedCfg = store.loadAgentConfig();
    expect(savedCfg?.apiKey).toBe("sk-test-123");
    expect(savedCfg?.baseUrl).toBe("https://api.minimaxi.com/v1");
  });
});

describe("End-to-End Server: Sidebar Conversation Persistence & SOP Booklet", () => {
  let instance: AppInstance | null = null;
  let tmpDir = "";

  afterEach(async () => {
    if (instance) {
      await instance.close();
      instance = null;
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
      tmpDir = "";
    }
  });

  it("persists every chat session to disk across restarts even without tool calls", async () => {
    tmpDir = createTempDir();
    instance = createPipettePilotApp({ dataDir: tmpDir, agentMode: "mock" });
    await new Promise<void>((resolve) => instance!.server.listen(0, resolve));
    const port1 = (instance.server.address() as { port: number }).port;
    const base1 = `http://127.0.0.1:${port1}`;

    // 1. 纯文本排障问答（不调用工具），也必须立刻保存到侧边栏 sessions
    const chat1 = await fetch(`${base1}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: "胰酶消化 2 分钟后细胞吹不起怎么办？" }),
    }).then((r) => r.json());

    expect(chat1.ok).toBe(true);
    expect(chat1.sessions).toHaveLength(1);
    expect(chat1.session.title).toContain("胰酶消化");
    expect(chat1.session.messages).toHaveLength(2);

    // 2. 新建第二个会话并生成 TDN 实验计划，勾选步骤并确认
    const newSess = await fetch(`${base1}/api/sessions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    expect(newSess.sessions).toHaveLength(2);

    const chat2 = await fetch(`${base1}/api/chat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        session_id: newSess.session.id,
        message: "生成 TDN 四链复溶组装与 native PAGE 验证计划",
      }),
    }).then((r) => r.json());

    expect(chat2.activePlan.plan.modules).toHaveLength(5);
    const planId = chat2.activePlan.plan.plan_id;

    const checked = await fetch(`${base1}/api/plans/${planId}/check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ module_code: "01", seq: 1, checked: true }),
    }).then((r) => r.json());
    expect(checked.activePlan.plan.modules[0].checklist[0].checked).toBe(true);

    // 3. 模拟服务重启，验证历史对话和实验计划勾选态全部从磁盘恢复！
    await instance.close();
    instance = createPipettePilotApp({ dataDir: tmpDir, agentMode: "mock" });
    await new Promise<void>((resolve) => instance!.server.listen(0, resolve));
    const port2 = (instance.server.address() as { port: number }).port;
    const base2 = `http://127.0.0.1:${port2}`;

    const sessionsAfter = await fetch(`${base2}/api/sessions`).then((r) => r.json());
    expect(sessionsAfter.sessions).toHaveLength(2);
    const plansAfter = await fetch(`${base2}/api/plans`).then((r) => r.json());
    expect(plansAfter.plans).toHaveLength(1);
    expect(plansAfter.plans[0].plan.modules[0].checklist[0].checked).toBe(true);

    // 4. 验证 ESP32-C3 0.96" OLED 位图打包、768 字节二进制帧与双向勾选同步
    const manifest = await fetch(`${base2}/api/device/active?profile=oled_128x64`).then((r) => r.json());
    expect(manifest.ok).toBe(true);
    expect(manifest.bytes_per_frame).toBe(768);
    expect(manifest.total_cards).toBeGreaterThan(10);

    const frameResp = await fetch(`${base2}/api/device/frame/${planId}/0.bin`);
    expect(frameResp.status).toBe(200);
    const frameBuf = new Uint8Array(await frameResp.arrayBuffer());
    expect(frameBuf.byteLength).toBe(768);
    expect(frameBuf.some((b) => b !== 0)).toBe(true); // 确实绘制出了非空中文像素！

    const syncRes = await fetch(`${base2}/api/device/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        plan_id: planId,
        module_code: "01",
        seq: 2,
        checked: true,
        event_type: "check",
        device_id: "luatos-esp32c3-test",
      }),
    }).then((r) => r.json());
    expect(syncRes.ok).toBe(true);
    expect(syncRes.activePlan.plan.modules[0].checklist[1].checked).toBe(true);
    expect(syncRes.activePlan.plan.modules[0].checklist[1].completed_at).toBeTruthy();

    // 5. 验证一键推送、设备心跳在线态、双向 checked_bits 与新批次重置
    const pushRes = await fetch(`${base2}/api/device/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ plan_id: planId }),
    }).then((r) => r.json());
    expect(pushRes.ok).toBe(true);
    expect(pushRes.target_plan_id).toBe(planId);

    const hbRes = await fetch(`${base2}/api/device/heartbeat`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        device_id: "luatos-esp32c3-01",
        ip: "192.168.1.189",
        rssi: -45,
        plan_id: planId,
        current_index: 3,
        module_code: "01",
        seq: 2,
      }),
    }).then((r) => r.json());
    expect(hbRes.ok).toBe(true);
    expect(hbRes.target_plan_id).toBe(planId);
    expect(hbRes.checked_bits.length).toBe(manifest.total_cards);
    expect(hbRes.checked_bits).toContain("1");

    const statusRes = await fetch(`${base2}/api/device/status`).then((r) => r.json());
    expect(statusRes.deviceStatus.online).toBe(true);
    expect(statusRes.deviceStatus.ip).toBe("192.168.1.189");

    const resetRes = await fetch(`${base2}/api/plans/${planId}/reset-check`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    }).then((r) => r.json());
    expect(resetRes.ok).toBe(true);
    expect(resetRes.activePlan.plan.modules[0].checklist[1].checked).toBe(false);
  });
});
