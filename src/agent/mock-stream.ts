import { randomUUID } from "node:crypto";
import type { StreamFn } from "@mariozechner/pi-agent-core";
import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Message,
  type Model,
  type ToolCall,
  type ToolResultMessage,
  type Usage,
} from "@mariozechner/pi-ai";
import type {
  CentrifugeConvertResult,
  DilutionResult,
  MolarityRecipeResult,
  OligoResuspensionResult,
  ReagentMixResult,
} from "../tools/lab-math.js";
import type { ExperimentPlanRecord, PlanModule } from "../types/plan.js";

const ZERO_USAGE: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

function todayDate(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function todayStamp(): string {
  return todayDate().replace(/-/g, "");
}

function getLatestUserText(messages: Message[]): string {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") {
      if (typeof m.content === "string") return m.content;
      return m.content
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n");
    }
  }
  return "";
}

function getToolResultsSinceLastUser(messages: Message[]): ToolResultMessage[] {
  const results: ToolResultMessage[] = [];
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "user") break;
    if (m.role === "toolResult") results.unshift(m);
  }
  return results;
}

function parseJsonToolResult<T>(msg?: ToolResultMessage): T | null {
  if (!msg || msg.isError) return null;
  const textPart = msg.content.find((c) => c.type === "text");
  if (!textPart || textPart.type !== "text") return null;
  try {
    return JSON.parse(textPart.text) as T;
  } catch {
    return null;
  }
}

function emitStreamedResponse(
  model: Model<any>,
  text: string,
  toolCalls: ToolCall[],
): ReturnType<StreamFn> {
  const stream = createAssistantMessageEventStream();

  queueMicrotask(async () => {
    const content: AssistantMessage["content"] = [];
    const partial: AssistantMessage = {
      role: "assistant",
      content,
      api: model.api,
      provider: model.provider,
      model: model.id,
      usage: ZERO_USAGE,
      stopReason: toolCalls.length > 0 ? "toolUse" : "stop",
      timestamp: Date.now(),
    };

    stream.push({ type: "start", partial: structuredClone(partial) });

    if (text) {
      const idx = content.length;
      content.push({ type: "text", text: "" });
      stream.push({ type: "text_start", contentIndex: idx, partial: structuredClone(partial) });
      const chunkSize = 20;
      for (let i = 0; i < text.length; i += chunkSize) {
        const delta = text.slice(i, i + chunkSize);
        (content[idx] as { type: "text"; text: string }).text += delta;
        stream.push({ type: "text_delta", contentIndex: idx, delta, partial: structuredClone(partial) });
      }
      stream.push({ type: "text_end", contentIndex: idx, content: text, partial: structuredClone(partial) });
    }

    for (const tc of toolCalls) {
      const idx = content.length;
      content.push(tc);
      stream.push({ type: "toolcall_start", contentIndex: idx, partial: structuredClone(partial) });
      stream.push({
        type: "toolcall_delta",
        contentIndex: idx,
        delta: JSON.stringify(tc.arguments),
        partial: structuredClone(partial),
      });
      stream.push({ type: "toolcall_end", contentIndex: idx, toolCall: tc, partial: structuredClone(partial) });
    }

    const finalMessage: AssistantMessage = {
      ...partial,
      content,
      stopReason: toolCalls.length > 0 ? "toolUse" : "stop",
      timestamp: Date.now(),
    };

    stream.push({
      type: "done",
      reason: toolCalls.length > 0 ? "toolUse" : "stop",
      message: finalMessage,
    });
    stream.end(finalMessage);
  });

  return stream;
}

function buildTdnModules(oligoRes: OligoResuspensionResult): PlanModule[] {
  return [
    {
      code: "01",
      title: "复溶与对半分装",
      summary: "A 份本次直接组装；B 份保存。全程不加 TCEP、不用脱盐柱。",
      materials: [
        { item: "P1–P4", usage: "P1-SH、P2-SH、P3-SH、P4-21，各 1 管。" },
        { item: "耗材", usage: "无核酸酶水、8 支低吸附管、滤芯枪头、标签、冰盒。" },
        { item: "设备", usage: "移液器、微量离心机、-20°C 冰箱。" },
      ],
      tables: [
        {
          title: `${oligoRes.target_conc_um} μM 母液与分装表`,
          headers: oligoRes.table_headers,
          rows: oligoRes.table_rows,
        },
      ],
      checklist: [
        { seq: 1, action: "先看复溶记录。若已加水，不要再次按表加水。" },
        { seq: 2, action: "若仍是干粉，短暂离心后按表加入无核酸酶水。" },
        { seq: 3, action: "轻弹混匀。室温放 5 分钟。短暂离心收液。", duration_sec: 300 },
        { seq: 4, action: "标好 P1-A / P1-B，依次标好四条链。" },
        { seq: 5, action: "溶解均匀后按表对半分。四条链仍分别装管。" },
        { seq: 6, action: "B 份密封，立即放 -20°C。A 份放冰上待用。" },
        { seq: 7, action: "写浓度、日期、体积、冰箱位置。A 份余量也冷冻保存。" },
      ],
      special_cases: [
        {
          title: "已复溶时怎么处理",
          headers: ["情况", "操作"],
          rows: [
            ["已按厂家 Add 加水", "按 100 μM 使用；对实际剩余体积对半分。"],
            ["用过部分样品", "对剩余母液分两份，不照搬原始分装体积。"],
            ["加水量不同", "C(μM) = 1000 × n(nmol) / V(μL)。先核对浓度，再配第 02 页工作液。"],
          ],
        },
      ],
      notes: [
        "nmol 是物质的量，不是分子量。干粉未完全溶解时不要分装。",
        "B 份保持未还原、未混合。减少冻融，不把实验剩液倒回母液。",
        "若质检单为保护型巯基修饰，可先组装再还原；若为裸露 SH，多带可能包含二硫键二聚体。",
      ],
    },
    {
      code: "02",
      title: "配 50 μM 核酸工作液与组装缓冲液",
      summary: "只稀释 A 份中的小部分（各得 10 μL）；本次组装缓冲液为 10 mM Tris pH 7.4、5 mM MgCl2、50 mM NaCl。",
      materials: [
        { item: "四条 A 份母液", usage: "P1-A、P2-A、P3-A、P4-A；本表要求均为 100 μM。" },
        { item: "缓冲液储液", usage: "1 M Tris-HCl pH 7.4、1 M MgCl2、1 M NaCl、无核酸酶水。" },
        { item: "耗材与标签", usage: "低吸附管、滤芯枪头、冰盒；标 P1-W50 ~ P4-W50。" },
      ],
      tables: [
        {
          title: "稀释表：四条链分管，各得到 10 μL 工作液（50 μM）",
          headers: ["工作液管", "100 μM 母液", "加水", "得到"],
          rows: [
            ["P1-W50", "P1-A：5 μL", "5 μL", "10 μL，50 μM"],
            ["P2-W50", "P2-A：5 μL", "5 μL", "10 μL，50 μM"],
            ["P3-W50", "P3-A：5 μL", "5 μL", "10 μL，50 μM"],
            ["P4-W50", "P4-A：5 μL", "5 μL", "10 μL，50 μM"],
          ],
        },
        {
          title: "1×组装液：配 1 mL（供稀释和补液使用）",
          headers: ["组分", "加入量", "终浓度"],
          rows: [
            ["100 mM Tris (pH 7.4)", "100 μL", "10 mM"],
            ["100 mM MgCl2", "50 μL", "5 mM"],
            ["1 M NaCl", "50 μL", "50 mM"],
            ["无核酸酶水", "800 μL", "总量 1000 μL"],
          ],
        },
      ],
      checklist: [
        { seq: 1, action: "先看母液标签，确认 100 μM；不是该浓度则按下表重算。" },
        { seq: 2, action: "4 支 W50 管各先加 5 μL 无核酸酶水，再分别加入 5 μL 对应 A 份母液，每次换枪头。" },
        { seq: 3, action: "轻混并短暂离心，标明 50 μM、10 μL 与日期；A/B 母液放回 -20°C。" },
        { seq: 4, action: "按表配制中间液及 1×组装液，小份试纸检查 pH 约 7.4，放冰上待用。" },
      ],
      special_cases: [
        {
          title: "特殊情况：现有浓度不为 100 μM 时配 10 μL、50 μM 工作液",
          headers: ["现有浓度", "对应配法"],
          rows: [
            ["已经是 50 μM", "直接取用。不再 1:1 加水，否则会变成 25 μM。"],
            ["其他浓度 C > 50 μM", "取母液 500 / C μL；水补至总量 10 μL（C 单位为 μM）。"],
            ["低于 50 μM", "加水不能变成 50 μM；需按实际浓度重算组装反应。"],
          ],
        },
      ],
      notes: [
        "100 → 50 μM 的稀释只做一次，不要对标有 W50 的管再次对半加水。",
        "TBE 只用于制胶和跑胶，不能当作组装液使用。",
        "第 03 页只取 W50 工作液，不取 100 μM 母液。",
      ],
    },
    {
      code: "03",
      title: "直接组装 TDN 与对照反应",
      summary: "取 50 μM 工作液；完整反应 20 μL，四链各 5 μM，摩尔比 1:1:1:1。",
      materials: [
        { item: "DNA 工作液", usage: "P1-W50、P2-W50、P3-W50、P4-W50；不还原、不脱盐。" },
        { item: "溶液与耗材", usage: "中间液、无核酸酶水、PCR 管、冰盒。" },
        { item: "设备", usage: "带热盖 PCR 仪或梯度温控仪。" },
      ],
      tables: [
        {
          title: "反应配方：每列各配 1 管，总量均为 20 μL",
          headers: ["组分", "完整 TDN", "三链对照", "单链对照（各 1 管）"],
          rows: [
            ["P1-W50 (50 μM)", "2 μL", "2 μL", "对应链 2 μL"],
            ["P2-W50 (50 μM)", "2 μL", "2 μL", "—"],
            ["P3-W50 (50 μM)", "2 μL", "2 μL", "—"],
            ["P4-W50 (50 μM)", "2 μL", "不加", "—"],
            ["100 mM Tris / 100 mM MgCl2 / 1 M NaCl", "2 / 1 / 1 μL", "2 / 1 / 1 μL", "2 / 1 / 1 μL"],
            ["无核酸酶水", "8 μL", "10 μL", "14 μL"],
          ],
        },
      ],
      checklist: [
        { seq: 1, action: "分别标记 TDN-4链 与 对照-3链，按表加入组分并轻混瞬离。" },
        { seq: 2, action: "两管同时放入 PCR 仪：95°C 变性 10 分钟（合盖并开启热盖）。", duration_sec: 600 },
        { seq: 3, action: "从 95°C 以约 1.2°C / 分钟缓慢降至 25°C（约 58 分钟）。", duration_sec: 3480 },
        { seq: 4, action: "4°C 静置 30 分钟后短暂离心收液，当天跑胶。", duration_sec: 1800 },
        { seq: 5, action: "另按单链表配 P1 / P2 / P3 / P4 四管（各 5 μM），单链不做退火，直接置冰上。" },
      ],
      notes: [
        "全部按 50 μM 工作液计算，不要混用 100 μM 母液加样量。",
        "三链对照必须与完整 TDN 同炉退火，不要把未退火三链当组装中间体对照。",
        "5 μM 是各链投料浓度，不代表已得到 5 μM 纯完整 TDN。",
      ],
    },
    {
      code: "04",
      title: "8% native PAGE 制胶、上样与成像",
      summary: "1×TBE 体系，小型 1 mm 胶配 10 mL；5 μM 样品先 10 倍稀释至 0.5 μM 供上样。",
      materials: [
        { item: "制胶试剂", usage: "40% Acr/Bis (19:1)、5×TBE、10% APS、TEMED、水。" },
        { item: "上样与染色", usage: "自配 6×上样液（甘油/溴酚蓝）、1×组装液、SuperRed (10,000×)。" },
        { item: "设备", usage: "1 mm 制胶装置、8 孔梳、低温电泳条件、凝胶成像仪。" },
      ],
      tables: [
        {
          title: "8% native 胶配方：10.00 mL",
          headers: ["组分", "加入量", "说明"],
          rows: [
            ["40% Acr/Bis (19:1)", "2.00 mL", "未聚合有毒，戴手套操作"],
            ["5×TBE", "2.00 mL", "终浓度 1×TBE"],
            ["水", "5.89 mL", "轻混避泡"],
            ["10% APS", "100 μL", "最后加"],
            ["TEMED", "10 μL", "APS 后加，立即灌胶"],
          ],
        },
        {
          title: "8 孔泳道表（完整 TDN 的 7、8 孔为同批技术重复）",
          headers: ["孔", "样品", "孔", "样品"],
          rows: [
            ["1", "10/20 bp ladder（无则留空）", "5", "P4 单链 (0.5 μM)"],
            ["2", "P1 单链 (0.5 μM)", "6", "P1+P2+P3 三链对照"],
            ["3", "P2 单链 (0.5 μM)", "7", "完整四链 TDN"],
            ["4", "P3 单链 (0.5 μM)", "8", "完整四链 TDN 重复孔"],
          ],
        },
      ],
      checklist: [
        { seq: 1, action: "装好玻璃板确认不漏；混合 Acr/Bis、TBE 和水，最后加 APS 与 TEMED 立即灌胶。" },
        { seq: 2, action: "插梳子室温凝固 30–40 分钟；装入电泳槽并加 1×TBE 缓冲液。", duration_sec: 1800 },
        { seq: 3, action: "将各 5 μM 样品 2 μL + 18 μL 1×组装液稀释至 0.5 μM，按每孔 6 μL 混合上样（不加热）。" },
        { seq: 4, action: "4°C 冷室或冷却条件下 100 V 恒压跑胶 60–90 分钟，染料前沿至胶长 2/3–3/4 停电。", duration_sec: 3600 },
        { seq: 5, action: "配 20 mL 3× SuperRed 泡染液，避光室温轻摇泡染 30 分钟后紫外成像，保存未裁剪原图。", duration_sec: 1800 },
      ],
      special_cases: [
        {
          title: "成像与批次记录表",
          headers: ["项目", "填写"],
          rows: [
            ["染料货号 / 批次", "________________________________________"],
            ["电压 / 跑胶时长", "________________________________________"],
            ["未裁剪原图文件名", "________________________________________"],
          ],
        },
      ],
      notes: [
        "不加 SDS、尿素、DTT 或 TCEP；勿用含变性剂的蛋白上样液替代。",
        "单链染色荧光常弱于双链或 TDN，不要单凭亮度判断单链加错量。",
        "同批 7、8 两孔属于技术重复，不等于两次独立组装重复。",
      ],
    },
    {
      code: "05",
      title: "结果判读、留样保存与参考依据",
      summary: "先比对 7、8 孔一致性，再与单链及三链对照比较迁移位置；留样标注未还原状态。",
      materials: [
        { item: "数据与保存", usage: "未裁剪原图、泳道表、低吸附管、标签、-20°C 冰箱。" },
      ],
      tables: [],
      checklist: [
        { seq: 1, action: "在原图副本标好 1–8 孔号，检查两个完整 TDN 重复孔条带是否一致。" },
        { seq: 2, action: "如实记录主带、多带、拖尾与孔口滞留，不只截取最好看的区域。" },
        { seq: 3, action: "剩余未加上样液的组装产物分装小管，标签写清「未还原」后放 -20°C。" },
        { seq: 4, action: "A、B 母液与 W50 余量密封回存 -20°C，标签严格区分 100 / 50 μM。" },
      ],
      special_cases: [
        {
          title: "胶图判读决策表",
          headers: ["现象", "记录 / 下一步"],
          rows: [
            ["四链出现清晰、可重复的新主带", "若与单链、三链可区分，记录「支持四链组装」，不预设迁移顺序。"],
            ["四链多带、拖尾或孔口滞留", "保留原图；优先排查浓度、混匀、降温速率与跑胶发热。"],
            ["只有小分子条带，四链无新主带", "核对 P4 是否漏加、管号及 MgCl2 终浓度。"],
            ["怀疑 TBE 中 EDTA 影响结构", "另取新样对比 TAE-Mg native 胶与运行液条件。[2]"],
          ],
        },
        {
          title: "标签模板",
          headers: ["对象", "标签内容"],
          rows: [
            ["单链 B 份", "P1-B ｜ 100 μM ｜ 日期____ ｜ 体积____ ｜ 冻融____次"],
            ["TDN 留样", "TDN ｜ 未还原/未脱盐 ｜ 投料 5 μM ｜ 日期____ ｜ 缓冲液____"],
          ],
        },
      ],
      notes: [
        "PAGE 条带迁移变化支持四链组装，不能单独证明三维四面体几何结构。",
        "本轮为首轮可执行条件，后续上金电极或靶标识别验证需另行安排。",
      ],
    },
  ];
}

function buildCellPassageModules(
  cellLine: string,
  plateLabel: string,
  sampleCount: number,
  overage: number,
  mix: ReagentMixResult,
): PlanModule[] {
  const [pbs, trypsin, media] = mix.components;
  return [
    {
      code: "01",
      title: "超净台准备与试剂预温核算",
      summary: `${cellLine} ${plateLabel}（${sampleCount} 孔，留 ${overage}% 余量）；所有接触细胞的液体须 37°C 预温。`,
      materials: [
        { item: "细胞与容器", usage: `${cellLine} ${plateLabel}（汇合度 80–90%）、新培养板/瓶。` },
        { item: "试剂", usage: `无菌 1×PBS、0.25% 胰酶-EDTA、含 10% FBS 完全培养基、75% 酒精。` },
        { item: "耗材与设备", usage: "无菌滤芯枪头、15 mL 离心管、倒置显微镜、37°C 水浴锅与 CO2 培养箱。" },
      ],
      tables: [
        {
          title: `本批次试剂配液与用量表（按 ${mix.effective_reactions} 孔含余量核算）`,
          headers: ["试剂", "单孔用量", "本批准备总量", "预温与备注"],
          rows: mix.components.map((c) => [c.name, c.per_sample_formatted, c.total_formatted, c.notes || "37°C 预温"]),
        },
      ],
      checklist: [
        { seq: 1, action: "开启超净台风机与照明，75% 酒精彻底擦拭台面与移液器外壳。" },
        { seq: 2, action: "将 PBS、完全培养基和胰酶置于 37°C 水浴预温 15 分钟（胰酶勿长时间高温放置）。", duration_sec: 900 },
        { seq: 3, action: "倒置显微镜检查原板细胞汇合度、贴壁状态及有无疑似污染。" },
        { seq: 4, action: "新培养板提前在盖面标好细胞名、代次（P+1）、传代比例与日期。" },
      ],
      notes: [
        "试剂瓶入台前务必喷洒 75% 酒精并擦干瓶口，避免滴液带入污染。",
        "胰酶反复 37°C 加热易失活，建议小份分装使用。",
      ],
    },
    {
      code: "02",
      title: "润洗、胰酶消化与终止吹打",
      summary: `每孔 ${pbs.per_sample_formatted} PBS 润洗 → ${trypsin.per_sample_formatted} 胰酶 37°C 消化 2 分钟 → ${media.per_sample_formatted} 完全培养基终止。`,
      materials: [
        { item: "本页试剂", usage: `预温 PBS ${pbs.total_formatted}、0.25% 胰酶 ${trypsin.total_formatted}、完全培养基 ${media.total_formatted}。` },
        { item: "耗材", usage: "1 mL / 200 μL 无菌枪头、废液缸、计时器。" },
      ],
      tables: [
        {
          title: "单孔加样参数表",
          headers: ["步骤", "试剂", "单孔体积", "关键控制点"],
          rows: [
            ["润洗", "37°C PBS", pbs.per_sample_formatted, "沿孔壁慢加，吸尽残留血清"],
            ["消化", "0.25% 胰酶-EDTA", trypsin.per_sample_formatted, "37°C 约 2 min，镜下变圆即停"],
            ["终止", "完全培养基", media.per_sample_formatted, "贴壁轻柔吹打 5–8 次成单细胞"],
          ],
        },
      ],
      checklist: [
        { seq: 1, action: `倾斜孔板吸弃全部旧培养基，避免枪头刮伤单层细胞。` },
        { seq: 2, action: `每孔沿壁缓慢加入 ${pbs.per_sample_formatted} 预温 PBS，轻晃润洗后彻底吸弃。` },
        { seq: 3, action: `每孔加入 ${trypsin.per_sample_formatted} 0.25% 胰酶，晃匀覆盖孔底，37°C 消化 2 分钟。`, duration_sec: 120 },
        { seq: 4, action: "镜下确认细胞间隙增大、边缘发亮变圆，轻拍板侧见细胞呈片滑落。" },
        { seq: 5, action: `立即每孔加入 ${media.per_sample_formatted} 完全培养基终止消化，沿壁轻吹 5–8 次吹散成单细胞悬液。` },
      ],
      special_cases: [
        {
          title: "消化异常处理表",
          headers: ["现象", "处理"],
          rows: [
            ["2 分钟后仍贴壁吹不起", "切勿暴力吹打；放回 37°C 补消化 30–60 秒并随时镜检。"],
            ["消化过头细胞成团拉丝", "立即加 2 倍体积完全培养基，温和吹散后 200 ×g 离心 3 分钟去上清。"],
            ["孔内产生大量气泡", "移液器按至第一档缓慢吹液，枪头始终浸在液面下贴壁操作。"],
          ],
        },
      ],
      notes: [
        "HEK293T 贴壁较松，PBS 润洗动作必须轻柔，切忌直冲孔底。",
        "残留血清会抑制胰酶活性，PBS 润洗后应尽量吸净。",
      ],
    },
    {
      code: "03",
      title: "分瓶接种、培养与批次记录",
      summary: "按目标比例接种至新孔板，十字摇匀后置 37°C 5% CO2 培养箱；完成台面消杀。",
      materials: [
        { item: "耗材与记录", usage: "已标记新培养板、15 mL 离心管（如需离心换液）、实验记录本。" },
      ],
      tables: [],
      checklist: [
        { seq: 1, action: "（如需去胰酶）将细胞悬液转入 15 mL 管，200 ×g 室温离心 3 分钟弃上清重悬。", duration_sec: 180 },
        { seq: 2, action: "按目标传代比例（常见 1:3 至 1:6）分装至新板，补齐新鲜完全培养基。" },
        { seq: 3, action: "水平画「十」字或「8」字轻柔摇匀（切忌顺时针打圈导致细胞聚集中心）。" },
        { seq: 4, action: "放入 37°C、5% CO2 培养箱，4–6 小时内尽量不移动孔板。" },
        { seq: 5, action: "清理废液，75% 酒精擦拭超净台面并开启 UV 照射 30 分钟。", duration_sec: 1800 },
      ],
      special_cases: [
        {
          title: "传代批次记录表",
          headers: ["项目", "填写"],
          rows: [
            ["细胞系 / 新代次", `${cellLine} / P________`],
            ["原板汇合度 / 传代比例", "________% / 1:________"],
            ["实际消化时长", "________ 分 ________ 秒"],
            ["镜检活率与异常备注", "________________________________________"],
          ],
        },
      ],
      notes: [
        "确认板盖与板底均已标记，避免换盖或叠放混淆样本。",
        "若发现单孔浑浊或疑似污染，立刻整孔隔离处理，禁止在台内吹打。",
      ],
    },
  ];
}

function buildGenericMixModules(
  title: string,
  subtitle: string,
  sampleCount: number,
  overage: number,
  mix: ReagentMixResult,
  extraSteps: PlanModule["checklist"],
  extraNotes: string[],
): PlanModule[] {
  return [
    {
      code: "01",
      title: "材料准备与预混液配制",
      summary: `${subtitle}（按 ${mix.effective_reactions} 份含 ${overage}% 余量精确换算）。`,
      materials: [
        { item: "试剂组分", usage: mix.components.map((c) => c.name).join("、") },
        { item: "耗材与设备", usage: "低吸附管/离心管、滤芯枪头、冰盒、微量离心机、移液器。" },
      ],
      tables: [
        {
          title: `体系配方表（${sampleCount} 份 + ${overage}% 余量 = ${mix.effective_reactions} 份）`,
          headers: ["组分", "单份加入量", "总配制量（含余量）", "备注"],
          rows: mix.components.map((c) => [c.name, c.per_sample_formatted, c.total_formatted, c.notes || "—"]),
        },
      ],
      checklist: [
        { seq: 1, action: "核对各试剂有效期与浓度标签，按要求置冰盒融化并短暂离心收液。" },
        { seq: 2, action: `按上表总量依次加入缓冲液/水及各组分，配制共 ${mix.total_mix_volume_formatted} 工作预混液。` },
        { seq: 3, action: "轻柔吹打或颠倒混匀后瞬离，避免剧烈涡旋起泡。" },
      ],
      notes: mix.warnings.length > 0 ? [...mix.warnings, ...extraNotes] : extraNotes,
    },
    {
      code: "02",
      title: "逐样分装、反应与批次记录",
      summary: `共 ${sampleCount} 份样品有序加样并执行主反应条件。`,
      materials: [
        { item: "反应耗材", usage: `标记好的 ${sampleCount} 支反应管/孔板、封膜或管盖、计时器。` },
      ],
      tables: [],
      checklist: extraSteps,
      special_cases: [
        {
          title: "批次执行记录表",
          headers: ["项目", "填写"],
          rows: [
            ["样品编号与数量", `共 ${sampleCount} 份：____________________________`],
            ["反应开始 / 结束时间", "________ : ________ 至 ________ : ________"],
            ["异常与偏离记录", "________________________________________"],
          ],
        },
      ],
      notes: [
        "逐管/逐孔加样时建议按行列顺序移动枪头，防漏加或重复加样。",
        "若使用有毒或腐蚀性试剂，必须在通风橱或生物安全柜内佩戴双层手套操作。",
      ],
    },
  ];
}

export const createMockStreamFn = (): StreamFn => {
  return (model, context) => {
    const userText = getLatestUserText(context.messages);
    const lower = userText.toLowerCase();
    const toolResults = getToolResultsSinceLastUser(context.messages);

    // 1. 异常排障问答
    if (/异常|排障|污染|吹不起|消化过头|气泡|条带|无条带|背景高/.test(userText)) {
      return emitStreamedResponse(
        model,
        [
          "### 湿实验现场排障建议",
          "1. **先稳住体系**：暂停下一步操作并保持盖合；如处于消化或酶促阶段，先判断是否需立即终止或移至冰上。",
          "2. **排查三大关键点**：复核试剂浓度与批次标签、确认实际移液体积与枪头密封、核对反应温度与时长。",
          "3. 如需把调整后的应急方案同步到当前实验计划的某一页，直接告诉我需要修改的页码（如「修改第 02 页」）即可。",
        ].join("\n\n"),
        [],
      );
    }

    // 2. 离心力换算
    if (/rpm|rcf|×g|xg|转子半径|离心力/i.test(lower) && !/方案|计划|手册|sop|传代|tdn|pcr|wb/i.test(lower)) {
      const cf = toolResults.find((r) => r.toolName === "calculate_centrifuge_rcf");
      if (!cf) {
        const radiusMatch = userText.match(/(?:半径|r)\s*[=:：]?\s*(\d+(?:\.\d+)?)\s*(?:cm)?/i);
        const rpmMatch = userText.match(/(\d+(?:\.\d+)?)\s*rpm/i);
        const rcfMatch = userText.match(/(\d+(?:\.\d+)?)\s*(?:×g|xg|\bg\b)/i);
        const args: Record<string, number> = { rotor_radius_cm: radiusMatch ? Number(radiusMatch[1]) : 8.5 };
        if (rcfMatch) args.rcf_xg = Number(rcfMatch[1]);
        else args.rpm = rpmMatch ? Number(rpmMatch[1]) : 3000;
        return emitStreamedResponse(model, "", [
          { type: "toolCall", id: `call_${randomUUID().slice(0, 8)}`, name: "calculate_centrifuge_rcf", arguments: args },
        ]);
      }
      const res = parseJsonToolResult<CentrifugeConvertResult>(cf);
      return emitStreamedResponse(
        model,
        res ? `### 离心力换算\n- **${res.summary}**\n- 公式：\`${res.formula}\`` : "请提供转子半径与转速/离心力数值。",
        [],
      );
    }

    // 3. 摩尔浓度称量
    if (/(?:分子量|mw|称量|称取|摩尔浓度|定容)/i.test(lower) && !/方案|计划|手册|sop|tdn|组装/i.test(lower)) {
      const mol = toolResults.find((r) => r.toolName === "calculate_molarity_recipe");
      if (!mol) {
        const mwMatch = userText.match(/(?:分子量|mw)\s*[=:：为是]?\s*(\d+(?:\.\d+)?)/i);
        const concMatch = userText.match(/(\d+(?:\.\d+)?)\s*(mM|μM|uM|nM|M)\b/);
        const volMlMatch = userText.match(/(\d+(?:\.\d+)?)\s*mL/i);
        const solvent = /dmso/i.test(userText) ? "DMSO" : "ddH2O";
        return emitStreamedResponse(model, "", [
          {
            type: "toolCall",
            id: `call_${randomUUID().slice(0, 8)}`,
            name: "calculate_molarity_recipe",
            arguments: {
              solute_name: solvent === "DMSO" ? "抑制剂干粉" : "溶质干粉",
              molecular_weight_g_mol: mwMatch ? Number(mwMatch[1]) : 420,
              target_concentration: concMatch ? Number(concMatch[1]) : 10,
              concentration_unit: (concMatch?.[2] as "M" | "mM" | "uM" | "μM" | "nM") || "mM",
              final_volume_ml: volMlMatch ? Number(volMlMatch[1]) : 2,
              solvent_name: solvent,
            },
          },
        ]);
      }
      const res = parseJsonToolResult<MolarityRecipeResult>(mol);
      if (!res) return emitStreamedResponse(model, "请提供分子量、目标浓度与体积。", []);
      return emitStreamedResponse(
        model,
        `### 称量配液结果\n- **需称取**：**\`${res.mass_formatted}\`** ${res.solute_name}（MW = ${res.molecular_weight_g_mol} g/mol）\n- **配法**：${res.instruction}`,
        [],
      );
    }

    // 4. 修改当前实验计划某一页
    if (/(?:修改|改成|调整|更新|删掉|删除)\s*第?\s*0?\d+\s*页/.test(userText)) {
      const got = toolResults.find((r) => r.toolName === "get_current_plan");
      const upd = toolResults.find((r) => r.toolName === "update_plan_module");
      if (!got) {
        return emitStreamedResponse(model, "", [
          { type: "toolCall", id: `call_${randomUUID().slice(0, 8)}`, name: "get_current_plan", arguments: {} },
        ]);
      }
      if (!upd) {
        const parsed = parseJsonToolResult<ExperimentPlanRecord>(got);
        if (!parsed?.plan) {
          return emitStreamedResponse(model, "当前还没有可修改的实验计划，请先生成一份计划。", []);
        }
        const mMatch = userText.match(/第?\s*0?(\d+)\s*页/);
        const code = String(mMatch ? Number(mMatch[1]) : 1).padStart(2, "0");
        const targetMod = parsed.plan.modules.find((m) => m.code === code) || parsed.plan.modules[0];
        const cloned = structuredClone(targetMod);
        cloned.notes = [...cloned.notes, `已按指令更新：${userText}`];
        return emitStreamedResponse(model, "", [
          {
            type: "toolCall",
            id: `call_${randomUUID().slice(0, 8)}`,
            name: "update_plan_module",
            arguments: {
              plan_id: parsed.plan.plan_id,
              operation: "replace",
              module_code: cloned.code,
              module: cloned,
            },
          },
        ]);
      }
      return emitStreamedResponse(model, "已更新对应模块页面，右侧 A4 实验计划已同步刷新。", []);
    }

    // 5. 生成多页 SOP 实验计划（先调确定性数学工具 → 再调 save_experiment_plan）
    const oligoRes = toolResults.find((r) => r.toolName === "calculate_oligo_resuspension");
    const mixRes = toolResults.find((r) => r.toolName === "calculate_reagent_mix");
    const dilRes = toolResults.find((r) => r.toolName === "calculate_dilution");
    const savedPlan = toolResults.find((r) => r.toolName === "save_experiment_plan");

    const isTdn = /tdn|四面体|复溶|oligo|native\s*page|四链/i.test(lower);
    const isPassage = /传代|胰酶|消化|hek293|hela|细胞/i.test(lower);
    const isAntibody = /抗体|免疫|if|封闭|染色|稀释/i.test(lower);
    const isPcr = /pcr|qpcr|扩增|taq/i.test(lower);
    const isWb = /western|wb|ripa|裂解|上样/i.test(lower);

    const overageMatch = userText.match(/(\d+(?:\.\d+)?)\s*%\s*(?:余量|overage)/i) || userText.match(/留\s*(\d+(?:\.\d+)?)\s*%/i);
    const overage = overageMatch ? Number(overageMatch[1]) : 10;
    const groupRep = userText.match(/(\d+)\s*(?:个?处理组|组)\s*[×xX*]\s*(\d+)\s*(?:个?复孔|复孔|孔|管)/);
    const plateMatch = userText.match(/(6|12|24|48|96)\s*孔板/);
    const tubeMatch = userText.match(/(\d+)\s*(?:个?管|管|个?样品|样品)/);
    const sampleCount = groupRep
      ? Number(groupRep[1]) * Number(groupRep[2])
      : plateMatch
        ? Number(plateMatch[1])
        : tubeMatch
          ? Number(tubeMatch[1])
          : isPcr
            ? 12
            : isWb
              ? 8
              : 6;

    // Turn 1: 调用计算工具
    if (!oligoRes && !mixRes && !dilRes) {
      if (isTdn) {
        return emitStreamedResponse(model, "", [
          {
            type: "toolCall",
            id: `call_${randomUUID().slice(0, 8)}`,
            name: "calculate_oligo_resuspension",
            arguments: {
              target_conc_um: 100,
              aliquot_count: 2,
              oligos: [
                { name: "P1-SH", nmol: 3.75 },
                { name: "P2-SH", nmol: 3.69 },
                { name: "P3-SH", nmol: 4.0 },
                { name: "P4-21", nmol: 2.58 },
              ],
            },
          },
        ]);
      }
      if (isAntibody) {
        const dilMatch = userText.match(/1\s*[:：]\s*(\d+)/);
        const factor = dilMatch ? Number(dilMatch[1]) : 1000;
        const perWellMatch = userText.match(/(\d+(?:\.\d+)?)\s*(?:μL|uL)/i);
        const perWell = perWellMatch ? Number(perWellMatch[1]) : 500;
        return emitStreamedResponse(model, "", [
          {
            type: "toolCall",
            id: `call_${randomUUID().slice(0, 8)}`,
            name: "calculate_dilution",
            arguments: {
              reagent_name: "一抗母液",
              diluent_name: "抗体稀释液 (PBST/BSA)",
              final_volume_ul: sampleCount * perWell,
              dilution_factor: factor,
              overage_percent: overage,
            },
          },
        ]);
      }
      if (isPcr) {
        return emitStreamedResponse(model, "", [
          {
            type: "toolCall",
            id: `call_${randomUUID().slice(0, 8)}`,
            name: "calculate_reagent_mix",
            arguments: {
              sample_count: sampleCount,
              overage_percent: overage,
              reaction_volume_ul: 20,
              diluent_name: "无核酸酶 ddH2O",
              components: [
                { name: "2× Taq Master Mix", stock_x: 2, final_x: 1, notes: "冰上操作" },
                { name: "上游引物 F (10 μM)", per_sample_ul: 1, notes: "冰上操作" },
                { name: "下游引物 R (10 μM)", per_sample_ul: 1, notes: "冰上操作" },
                { name: "模板 DNA（单管后加）", per_sample_ul: 1, notes: "分装后再加" },
              ],
            },
          },
        ]);
      }
      if (isWb) {
        return emitStreamedResponse(model, "", [
          {
            type: "toolCall",
            id: `call_${randomUUID().slice(0, 8)}`,
            name: "calculate_reagent_mix",
            arguments: {
              sample_count: sampleCount,
              overage_percent: overage,
              reaction_volume_ul: 100,
              diluent_name: "RIPA 裂解液",
              components: [
                { name: "100× PMSF / 蛋白酶抑制剂", stock_x: 100, final_x: 1, notes: "现配现用" },
                { name: "100× 磷酸酶抑制剂", stock_x: 100, final_x: 1, notes: "冰上操作" },
              ],
            },
          },
        ]);
      }
      // 默认细胞传代
      return emitStreamedResponse(model, "", [
        {
          type: "toolCall",
          id: `call_${randomUUID().slice(0, 8)}`,
          name: "calculate_reagent_mix",
          arguments: {
            sample_count: sampleCount,
            overage_percent: overage,
            components: [
              { name: "37°C 预温 PBS", per_sample_ul: 1000, notes: "沿壁润洗" },
              { name: "0.25% 胰酶-EDTA", per_sample_ul: 300, notes: "37°C 消化 2 min" },
              { name: "完全培养基", per_sample_ul: 1000, notes: "终止消化并吹打" },
            ],
          },
        },
      ]);
    }

    // Turn 2: 保存分页实验计划
    if (!savedPlan) {
      if (isTdn && oligoRes) {
        const parsed = parseJsonToolResult<OligoResuspensionResult>(oligoRes)!;
        return emitStreamedResponse(model, "", [
          {
            type: "toolCall",
            id: `call_${randomUUID().slice(0, 8)}`,
            name: "save_experiment_plan",
            arguments: {
              plan_id: `tdn_assembly_${todayStamp()}`,
              title: "TDN 四链直接组装与 8% native PAGE 验证",
              subtitle: "50 μM 工作液 / 20 μL 反应",
              date: todayDate(),
              modules: buildTdnModules(parsed),
              references: [
                { id: "[1]", source: "生工《巯基修饰 Oligo 还原办法》：保护型可先组装再还原。" },
                { id: "[2]", source: "Patel 等，Current Protocols 2022：native PAGE 低温运行与 TAE-Mg 对比条件。" },
                { id: "[3]", source: "IDT 寡核苷酸储存建议：单链分装、-20°C 避光保存，减少冻融。" },
              ],
            },
          },
        ]);
      }

      if (isAntibody && dilRes) {
        const dil = parseJsonToolResult<DilutionResult>(dilRes)!;
        const modules: PlanModule[] = [
          {
            code: "01",
            title: "样品润洗与封闭",
            summary: `${sampleCount} 孔免疫荧光染色；全程避干片、轻柔沿壁加液。`,
            materials: [
              { item: "样品与试剂", usage: `固定透化后的 ${sampleCount} 孔细胞、1×PBS、5% BSA 封闭液。` },
              { item: "耗材", usage: "移液器、无菌枪头、水平摇床、湿盒。" },
            ],
            tables: [],
            checklist: [
              { seq: 1, action: "吸弃固定/透化液，每孔加入 500 μL PBS 轻摇洗涤 5 分钟，重复 3 次。", duration_sec: 900 },
              { seq: 2, action: "吸尽残液后立即每孔加入 500 μL 5% BSA 封闭液，室温轻摇封闭 15–30 分钟。", duration_sec: 900 },
            ],
            notes: ["换液过程切勿让孔底干涸，否则会导致严重非特异性背景荧光。"],
          },
          {
            code: "02",
            title: "一抗精确稀释与避光孵育",
            summary: `1:${dil.dilution_factor} 稀释，留 ${overage}% 余量，终体积 ${dil.prepared_final_volume_formatted}。`,
            materials: [
              { item: "抗体与缓冲液", usage: `${dil.reagent_name}、${dil.diluent_name}。` },
              { item: "耗材", usage: "低吸附离心管、滤芯枪头、铝箔纸、湿盒。" },
            ],
            tables: [
              {
                title: `一抗工作液配制表（1:${dil.dilution_factor}，总量 ${dil.prepared_final_volume_formatted}）`,
                headers: ["组分", "加入量", "说明"],
                rows: [
                  [dil.diluent_name, dil.diluent_volume_formatted, "先加入管中"],
                  [dil.reagent_name, dil.stock_volume_formatted, "瞬离后吸取，轻柔混匀勿涡旋"],
                ],
              },
            ],
            checklist: [
              { seq: 1, action: "一抗原液冰上短暂离心收液，确认批号与稀释比。" },
              { seq: 2, action: `按表先加 ${dil.diluent_volume_formatted} ${dil.diluent_name}，再加 ${dil.stock_volume_formatted} ${dil.reagent_name} 轻柔颠倒混匀。` },
              { seq: 3, action: `吸弃封闭液，逐孔加入配好的一抗工作液（共 ${sampleCount} 孔）。` },
              { seq: 4, action: "置湿盒内避光室温孵育 60 分钟（或 4°C 过夜），记录起止时间。", duration_sec: 3600 },
            ],
            special_cases: [
              {
                title: "批次与孵育记录表",
                headers: ["项目", "填写"],
                rows: [
                  ["一抗货号 / 批号", "________________________________________"],
                  ["孵育温度 / 起止时间", "________________________________________"],
                ],
              },
            ],
            notes: dil.warnings.length > 0 ? dil.warnings : ["建议设置仅加二抗的阴性对照孔，用于区分非特异性染色。"],
          },
        ];
        return emitStreamedResponse(model, "", [
          {
            type: "toolCall",
            id: `call_${randomUUID().slice(0, 8)}`,
            name: "save_experiment_plan",
            arguments: {
              plan_id: `if_staining_${todayStamp()}`,
              title: `免疫荧光染色与一抗孵育 (${sampleCount} 孔, 1:${dil.dilution_factor})`,
              subtitle: `1:${dil.dilution_factor} 一抗 / 留 ${overage}% 余量`,
              date: todayDate(),
              modules,
            },
          },
        ]);
      }

      const mix = parseJsonToolResult<ReagentMixResult>(mixRes)!;
      if (isPassage || (!isPcr && !isWb)) {
        const cellLineMatch = userText.match(/(HEK293T|293T|HeLa|A549|MCF-?7|CHO|HepG2)/i);
        const cellLine = cellLineMatch ? cellLineMatch[1] : "HEK293T";
        const plateLabel = plateMatch ? `${plateMatch[1]}孔板` : `${sampleCount}孔板`;
        return emitStreamedResponse(model, "", [
          {
            type: "toolCall",
            id: `call_${randomUUID().slice(0, 8)}`,
            name: "save_experiment_plan",
            arguments: {
              plan_id: `cell_passage_${todayStamp()}`,
              title: `${cellLine} 细胞传代操作手册 (${plateLabel})`,
              subtitle: `${plateLabel} ${sampleCount} 孔 / 留 ${overage}% 余量`,
              date: todayDate(),
              modules: buildCellPassageModules(cellLine, plateLabel, sampleCount, overage, mix),
            },
          },
        ]);
      }

      if (isPcr) {
        return emitStreamedResponse(model, "", [
          {
            type: "toolCall",
            id: `call_${randomUUID().slice(0, 8)}`,
            name: "save_experiment_plan",
            arguments: {
              plan_id: `pcr_setup_${todayStamp()}`,
              title: `PCR 扩增体系配制与上机手册 (20 μL × ${sampleCount} 管)`,
              subtitle: `20 μL 反应 / ${sampleCount} 管 / 留 ${overage}% 余量`,
              date: todayDate(),
              modules: buildGenericMixModules(
                "PCR",
                `20 μL 反应 × ${sampleCount} 管`,
                sampleCount,
                overage,
                mix,
                [
                  { seq: 1, action: `向每管分装 19 μL 不含模板的预混液（共 ${sampleCount} 管），核对液面一致。` },
                  { seq: 2, action: "逐管加入 1 μL 对应模板 DNA（阴性对照管加 1 μL ddH2O），每管更换新枪头。" },
                  { seq: 3, action: "盖紧管盖瞬离 30 秒去除管壁液滴与气泡。", duration_sec: 30 },
                  { seq: 4, action: "放入 PCR 仪，核对退火温度与循环数后启动程序并记录上机时间。" },
                ],
                ["模板与预混液分区操作，使用带滤芯枪头严防气溶胶污染。"],
              ),
            },
          },
        ]);
      }

      return emitStreamedResponse(model, "", [
        {
          type: "toolCall",
          id: `call_${randomUUID().slice(0, 8)}`,
          name: "save_experiment_plan",
          arguments: {
            plan_id: `wb_lysis_${todayStamp()}`,
            title: `Western Blot 蛋白裂解与制样手册 (${sampleCount} 样)`,
            subtitle: `100 μL RIPA / ${sampleCount} 样 / 留 ${overage}% 余量`,
            date: todayDate(),
            modules: buildGenericMixModules(
              "Western Blot",
              `每样 100 μL RIPA × ${sampleCount} 样`,
              sampleCount,
              overage,
              mix,
              [
                { seq: 1, action: `每样加入 100 μL 预冷含抑制剂 RIPA 裂解液，冰上裂解 30 分钟（每 10 分钟涡旋 1 次）。`, duration_sec: 1800 },
                { seq: 2, action: "4°C、12000 ×g 高速离心 15 分钟，小心吸取上清转入新 EP 管。", duration_sec: 900 },
                { seq: 3, action: "取小份做 BCA 定量，余液按 4:1 加入 5× Loading Buffer。" },
                { seq: 4, action: "95°C 金属浴加热变性 10 分钟，冰上冷却后上样或 -20°C 保存。", duration_sec: 600 },
              ],
              ["PMSF 有毒且水溶液中易水解，需临用前加入 RIPA 中；全程冰上防蛋白降解。"],
            ),
          },
        },
      ]);
    }

    // Turn 3: 简洁清晰的总结
    const saved = parseJsonToolResult<{ plan_id: string; title: string; module_count: number }>(savedPlan);
    return emitStreamedResponse(
      model,
      [
        `已为你生成标准分页实验计划手册：**${saved?.title || "实验计划"}**（共 **${saved?.module_count || 0} 页**，每页含材料表、定量配方表、可勾选操作表与注意事项）。`,
        "",
        "你可以点击下方卡片在右侧展开逐页审阅、直接勾选操作进度，或点击右上角 **「打印 / 导出 PDF」** 输出按页分排的 A4 实验室台面手册；也可以告诉我需要调整哪一页（例如「修改第 02 页的配方」）。",
      ].join("\n"),
      [],
    );
  };
};
