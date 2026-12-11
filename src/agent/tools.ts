import type { AgentTool } from "@mariozechner/pi-agent-core";
import { Type } from "@mariozechner/pi-ai";
import type { SessionStore } from "../store/session-store.js";
import {
  calculateCentrifugeRcf,
  calculateDilution,
  calculateMolarityRecipe,
  calculateOligoResuspension,
  calculateReagentMix,
} from "../tools/lab-math.js";
import { type ExperimentPlan, type PlanModule, renderExperimentPlanMarkdown } from "../types/plan.js";

export interface AgentToolDeps {
  store: SessionStore;
}

const ReagentComponentSchema = Type.Object({
  name: Type.String({ description: "试剂名称，如 '2× Taq Master Mix' / '抗 GAPDH 一抗' / '0.25% 胰酶'" }),
  per_sample_ul: Type.Optional(Type.Number({ description: "单样/单孔所需体积（μL）；若使用倍数或稀释比则留空" })),
  stock_x: Type.Optional(Type.Number({ description: "母液浓度倍数，如 10 表示 10× Buffer" })),
  final_x: Type.Optional(Type.Number({ description: "终浓度倍数，如 1 表示 1×" })),
  dilution_factor: Type.Optional(Type.Number({ description: "稀释倍数，如 1000 表示 1:1000" })),
  notes: Type.Optional(Type.String({ description: "备注，如 冰上操作 / 避光" })),
});

const CalculateReagentMixParams = Type.Object({
  sample_count: Type.Number({ description: "总样品数或孔数（如 3组×3复孔 = 9）" }),
  overage_percent: Type.Optional(Type.Number({ description: "余量百分比，推荐 10" })),
  reaction_volume_ul: Type.Optional(Type.Number({ description: "单样/单反应最终总体积（μL）" })),
  diluent_name: Type.Optional(Type.String({ description: "补齐终体积的缓冲液/水名称" })),
  components: Type.Array(ReagentComponentSchema, { description: "组分列表" }),
});

const CalculateDilutionParams = Type.Object({
  reagent_name: Type.String({ description: "待稀释试剂/抗体/母液名称" }),
  diluent_name: Type.Optional(Type.String({ description: "稀释液名称，默认 缓冲液" })),
  final_volume_ul: Type.Number({ description: "目标配制终体积（μL，如 10 mL 填 10000）" }),
  dilution_factor: Type.Optional(Type.Number({ description: "稀释倍数（如 1:1000 填 1000）" })),
  stock_conc: Type.Optional(Type.Number({ description: "母液浓度数值（与 target_conc 同单位）" })),
  target_conc: Type.Optional(Type.Number({ description: "目标终浓度数值（与 stock_conc 同单位）" })),
  conc_unit: Type.Optional(Type.String({ description: "浓度单位，如 μM / mM / mg/mL" })),
  overage_percent: Type.Optional(Type.Number({ description: "额外余量百分比，默认 0" })),
});

const CalculateOligoResuspensionParams = Type.Object({
  target_conc_um: Type.Optional(Type.Number({ description: "目标母液浓度（μM），默认 100" })),
  aliquot_count: Type.Optional(Type.Number({ description: "分装份数（如 2 表示 A/B 对半分装），默认 2" })),
  oligos: Type.Array(
    Type.Object({
      name: Type.String({ description: "链/引物名称，如 P1-SH" }),
      nmol: Type.Number({ description: "干粉实得量（nmol），如 3.75" }),
    }),
    { description: "需要复溶的寡核苷酸/引物列表" },
  ),
});

const CalculateMolarityParams = Type.Object({
  solute_name: Type.String({ description: "溶质名称，如 'NaCl' / 'Tris base' / '抑制剂干粉'" }),
  molecular_weight_g_mol: Type.Number({ description: "分子量 MW（g/mol）" }),
  target_concentration: Type.Number({ description: "目标浓度数值" }),
  concentration_unit: Type.Union(
    [Type.Literal("M"), Type.Literal("mM"), Type.Literal("uM"), Type.Literal("μM"), Type.Literal("nM")],
    { description: "浓度单位" },
  ),
  final_volume_ml: Type.Number({ description: "终体积（mL）" }),
  solvent_name: Type.Optional(Type.String({ description: "溶剂名称，默认 ddH2O" })),
});

const CalculateCentrifugeParams = Type.Object({
  rotor_radius_cm: Type.Number({ description: "转子半径（cm），台式微量离心机常见 8.5 cm" }),
  rpm: Type.Optional(Type.Number({ description: "转速 rpm（换算为 ×g）" })),
  rcf_xg: Type.Optional(Type.Number({ description: "离心力 ×g（换算为 rpm）" })),
});

const PlanTableSchema = Type.Object({
  title: Type.String({ description: "表题，如 '100 μM 母液与分装表' / '反应配方：每列各配 1 管，总量均为 20 μL' / '已复溶时怎么处理'" }),
  headers: Type.Array(Type.String(), { description: "表头列名数组" }),
  rows: Type.Array(Type.Array(Type.String()), { description: "表格行数组，每行单元格数需与 headers 一致" }),
});

const PlanModuleSchema = Type.Object({
  code: Type.String({ description: "两位模块页码编号，如 '01', '02', '03'" }),
  title: Type.String({ description: "模块标题，如 '复溶与对半分装' / '配组装缓冲液与使用液'" }),
  summary: Type.String({ description: "一句话核心范围与硬约束（如 'A 份本次直接组装；B 份保存。全程不加 TCEP、不用脱盐柱。'）" }),
  materials: Type.Array(
    Type.Object({
      item: Type.String({ description: "材料分类，如 '试剂' / '耗材' / '设备' / '标签'" }),
      usage: Type.String({ description: "具体规格、用途或数量" }),
    }),
    { description: "本页材料表" },
  ),
  tables: Type.Array(PlanTableSchema, {
    description: "本页核心定量配方表、稀释表、分装表、泳道表或余量核算表（可放 0 到多个）",
  }),
  checklist: Type.Array(
    Type.Object({
      seq: Type.Number({ description: "从 1 开始的连续序号" }),
      action: Type.String({ description: "简明原子操作句，一行一件事，便于实验台勾选完成 □" }),
      duration_sec: Type.Optional(Type.Number({ description: "可选：该步涉及的明确计时秒数" })),
    }),
    { description: "操作表（序号 | 操作 | 完成 □）" },
  ),
  special_cases: Type.Optional(
    Type.Array(PlanTableSchema, {
      description:
        "条件分支与辅助表（如 '已复溶时怎么处理'、'特殊情况'、'本次不使用的材料'、'结果判读对照表'、'标签模板'、'批次/成像记录表'）",
    }),
  ),
  notes: Type.Array(Type.String(), {
    description: "注意事项短句提醒数组（每条清晰、克制、说明适用边界）",
  }),
});

const SaveExperimentPlanParams = Type.Object({
  plan_id: Type.String({ description: "英文下划线唯一标识，如 tdn_assembly_20261204" }),
  title: Type.String({ description: "整份实验计划手册总标题" }),
  subtitle: Type.Optional(Type.String({ description: "页脚左侧体系摘要，如 '50 μM 工作液 / 20 μL 反应'" })),
  date: Type.Optional(Type.String({ description: "日期 YYYY-MM-DD" })),
  modules: Type.Array(PlanModuleSchema, {
    description: "分页实验模块列表（01, 02, 03... 每页对应一个独立实验阶段）",
  }),
  references: Type.Optional(
    Type.Array(
      Type.Object({
        id: Type.String({ description: "编号，如 '[1]'" }),
        source: Type.String({ description: "来源文献/说明书与适用边界说明" }),
      }),
      { description: "参考依据表" },
    ),
  ),
});

const UpdatePlanModuleParams = Type.Object({
  plan_id: Type.Optional(Type.String({ description: "目标计划 ID，留空则修改当前活动实验计划" })),
  operation: Type.Union([Type.Literal("replace"), Type.Literal("insert"), Type.Literal("delete")], {
    description: "replace（替换某页模块）、insert（新增一页模块）、delete（删除某页模块）",
  }),
  module_code: Type.String({ description: "目标模块编号，如 '01', '03'" }),
  module: Type.Optional(PlanModuleSchema),
});

const GetCurrentPlanParams = Type.Object({
  plan_id: Type.Optional(Type.String({ description: "可选，指定计划 ID；留空返回当前活动实验计划" })),
});

export function createPipetteTools(deps: AgentToolDeps): AgentTool<any, any>[] {
  const calculateMixTool: AgentTool<typeof CalculateReagentMixParams> = {
    name: "calculate_reagent_mix",
    label: "体系换算",
    description: "精确计算多孔/多管实验的试剂配液体系（含余量与补齐缓冲液）。所有体积换算必须调用工具，严禁心算！",
    parameters: CalculateReagentMixParams,
    execute: async (_id, params) => {
      const result = calculateReagentMix(params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result };
    },
  };

  const calculateDilutionTool: AgentTool<typeof CalculateDilutionParams> = {
    name: "calculate_dilution",
    label: "稀释换算",
    description: "按稀释倍数或 C1V1=C2V2 精确计算母液与稀释液体积；吸取量 < 0.5 μL 时自动给出两步梯度稀释方案。",
    parameters: CalculateDilutionParams,
    execute: async (_id, params) => {
      const result = calculateDilution(params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result };
    },
  };

  const calculateOligoTool: AgentTool<typeof CalculateOligoResuspensionParams> = {
    name: "calculate_oligo_resuspension",
    label: "干粉复溶与分装换算",
    description:
      "按 V(μL) = 1000 × n(nmol) / C(μM) 精确计算 DNA/引物/Oligo 干粉加水量与 A/B 分装体积，直接返回可直接写入 SOP 表格的行数据。",
    parameters: CalculateOligoResuspensionParams,
    execute: async (_id, params) => {
      const result = calculateOligoResuspension(params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result };
    },
  };

  const calculateMolarityTool: AgentTool<typeof CalculateMolarityParams> = {
    name: "calculate_molarity_recipe",
    label: "称量配液换算",
    description: "根据分子量、目标摩尔浓度（M/mM/μM/nM）与终体积（mL），精确计算溶质称量质量（mg/g）。",
    parameters: CalculateMolarityParams,
    execute: async (_id, params) => {
      const result = calculateMolarityRecipe(params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result };
    },
  };

  const calculateCentrifugeTool: AgentTool<typeof CalculateCentrifugeParams> = {
    name: "calculate_centrifuge_rcf",
    label: "离心力换算",
    description: "根据转子半径（cm）精确换算相对离心力（×g）与转速（rpm）。",
    parameters: CalculateCentrifugeParams,
    execute: async (_id, params) => {
      const result = calculateCentrifugeRcf(params);
      return { content: [{ type: "text", text: JSON.stringify(result, null, 2) }], details: result };
    },
  };

  const savePlanTool: AgentTool<typeof SaveExperimentPlanParams> = {
    name: "save_experiment_plan",
    label: "生成分页实验计划",
    description:
      "保存结构化多页实验室 SOP 实验计划手册（01, 02, 03... 每页包含材料表、定量配方/稀释表、可勾选操作表、特殊情况/判读/记录表、注意事项与参考依据），并自动在前端渲染为可打印 A4 手册。",
    parameters: SaveExperimentPlanParams,
    execute: async (_id, params) => {
      const plan: ExperimentPlan = {
        plan_id: params.plan_id,
        title: params.title,
        subtitle: params.subtitle,
        date: params.date || new Date().toISOString().slice(0, 10),
        created_by: "Pi Agent",
        modules: params.modules as PlanModule[],
        references: params.references,
      };
      const record = deps.store.savePlan(plan);
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                saved: true,
                plan_id: record.plan.plan_id,
                title: record.plan.title,
                module_count: record.plan.modules.length,
                validation: record.validation,
                markdown_length: renderExperimentPlanMarkdown(record.plan).length,
              },
              null,
              2,
            ),
          },
        ],
        details: record,
      };
    },
  };

  const updateModuleTool: AgentTool<typeof UpdatePlanModuleParams> = {
    name: "update_plan_module",
    label: "修改计划单页模块",
    description: "对当前实验计划中的某一页模块（如 '02'）进行定向替换、插入或删除，无需重写整份多页手册。",
    parameters: UpdatePlanModuleParams,
    execute: async (_id, params) => {
      const existing = params.plan_id ? deps.store.getPlan(params.plan_id) : deps.store.getActivePlan();
      if (!existing) throw new Error("当前没有可修改的实验计划，请先生成计划");

      const modules = structuredClone(existing.plan.modules);
      const idx = modules.findIndex((m) => m.code === params.module_code.padStart(2, "0"));

      if (params.operation === "delete") {
        if (idx < 0) throw new Error(`未找到模块 ${params.module_code}`);
        if (modules.length <= 1) throw new Error("至少保留 1 个模块");
        modules.splice(idx, 1);
      } else if (params.operation === "insert") {
        if (!params.module) throw new Error("insert 操作必须提供 module 内容");
        const targetIndex = idx >= 0 ? idx : modules.length;
        modules.splice(targetIndex, 0, params.module as PlanModule);
      } else {
        if (idx < 0) throw new Error(`未找到模块 ${params.module_code}`);
        if (!params.module) throw new Error("replace 操作必须提供 module 内容");
        modules[idx] = params.module as PlanModule;
      }

      // 重新按顺序规范模块编号 01, 02, ...
      const renumbered = modules.map((m, i) => ({ ...m, code: String(i + 1).padStart(2, "0") }));
      const updated = deps.store.updatePlan(existing.plan.plan_id, {
        ...existing.plan,
        modules: renumbered,
      });

      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(
              {
                updated: true,
                plan_id: updated.plan.plan_id,
                module_count: updated.plan.modules.length,
                validation: updated.validation,
              },
              null,
              2,
            ),
          },
        ],
        details: updated,
      };
    },
  };

  const getCurrentPlanTool: AgentTool<typeof GetCurrentPlanParams> = {
    name: "get_current_plan",
    label: "读取当前实验计划",
    description: "获取当前活动（或指定 ID）的多页实验计划结构，便于查阅或按用户要求修改某一页。",
    parameters: GetCurrentPlanParams,
    execute: async (_id, params) => {
      const record = params.plan_id ? deps.store.getPlan(params.plan_id) : deps.store.getActivePlan();
      if (!record) {
        return {
          content: [{ type: "text", text: JSON.stringify({ found: false, message: "当前尚未生成实验计划" }) }],
          details: { found: false },
        };
      }
      return {
        content: [{ type: "text", text: JSON.stringify(record, null, 2) }],
        details: record,
      };
    },
  };

  return [
    calculateOligoTool,
    calculateMixTool,
    calculateDilutionTool,
    calculateMolarityTool,
    calculateCentrifugeTool,
    savePlanTool,
    updateModuleTool,
    getCurrentPlanTool,
  ];
}
