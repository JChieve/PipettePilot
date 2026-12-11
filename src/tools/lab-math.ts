/**
 * 生物实验确定性计算引擎
 * 所有涉及体系换算、稀释比例、梯度稀释、称量配液（摩尔浓度）与离心力（RCF/RPM）的计算
 * 均在此通过确定性代码完成，彻底杜绝大模型心算幻觉。
 */

export interface ReagentMixComponentInput {
  name: string;
  /** 单孔/单反应所需体积（μL），与 stock_x/final_x 或 dilution_factor 三选一 */
  per_sample_ul?: number;
  /** 母液倍数（如 10 表示 10× Buffer） */
  stock_x?: number;
  /** 终浓度倍数（如 1 表示 1×） */
  final_x?: number;
  /** 稀释倍数（如 1000 表示 1:1000 稀释） */
  dilution_factor?: number;
  /** 备注（如 避光 / 冰上操作） */
  notes?: string;
}

export interface ReagentMixInput {
  /** 总样品/孔数（例如 3 处理组 × 3 复孔 = 9） */
  sample_count: number;
  /** 余量百分比，如 10 表示留 10% 余量，默认 10 */
  overage_percent?: number;
  /** 单孔/单反应最终总体积（μL），如填写且提供 diluent_name，将自动计算补齐稀释液体积 */
  reaction_volume_ul?: number;
  /** 补齐用的稀释液/缓冲液名称，如 "PBS" / "ddH2O" / "抗体稀释液" */
  diluent_name?: string;
  /** 组分列表 */
  components: ReagentMixComponentInput[];
}

export interface CalculatedComponent {
  name: string;
  per_sample_ul: number;
  total_ul: number;
  per_sample_formatted: string;
  total_formatted: string;
  notes?: string;
}

export interface ReagentMixResult {
  sample_count: number;
  overage_percent: number;
  effective_reactions: number;
  reaction_volume_ul?: number;
  total_mix_volume_ul: number;
  total_mix_volume_formatted: string;
  components: CalculatedComponent[];
  screen_highlight: string;
  warnings: string[];
}

export interface DilutionInput {
  reagent_name: string;
  /** 稀释液名称，默认 "缓冲液" */
  diluent_name?: string;
  /** 目标终体积（μL） */
  final_volume_ul: number;
  /** 稀释倍数（例如 1000 代表 1:1000）；若使用浓度换算则填 stock_conc & target_conc */
  dilution_factor?: number;
  /** 母液浓度数值（需与 target_conc 同单位） */
  stock_conc?: number;
  /** 目标浓度数值（需与 stock_conc 同单位） */
  target_conc?: number;
  /** 浓度单位，仅用于可读展示，如 "mM" / "mg/mL" / "×" */
  conc_unit?: string;
  /** 余量百分比（默认 0） */
  overage_percent?: number;
}

export interface SerialDilutionSuggestion {
  step1_factor: number;
  step1_instruction: string;
  step2_factor: number;
  step2_instruction: string;
}

export interface DilutionResult {
  reagent_name: string;
  diluent_name: string;
  dilution_factor: number;
  prepared_final_volume_ul: number;
  prepared_final_volume_formatted: string;
  stock_volume_ul: number;
  stock_volume_formatted: string;
  diluent_volume_ul: number;
  diluent_volume_formatted: string;
  screen_highlight: string;
  serial_dilution_suggestion?: SerialDilutionSuggestion;
  warnings: string[];
}

export interface MolarityRecipeInput {
  /** 溶质名称，如 "Tris base" / "DMSO 药物母液" / "NaCl" */
  solute_name: string;
  /** 分子量 MW（g/mol） */
  molecular_weight_g_mol: number;
  /** 目标浓度数值 */
  target_concentration: number;
  /** 目标浓度单位：M | mM | uM | μM | nM */
  concentration_unit: "M" | "mM" | "uM" | "μM" | "nM";
  /** 目标终体积（mL） */
  final_volume_ml: number;
  /** 溶剂名称，如 "ddH2O" / "DMSO" / "无水乙醇" */
  solvent_name?: string;
}

export interface MolarityRecipeResult {
  solute_name: string;
  solvent_name: string;
  molecular_weight_g_mol: number;
  target_concentration_formatted: string;
  final_volume_ml: number;
  mass_mg: number;
  mass_g: number;
  mass_formatted: string;
  instruction: string;
  warnings: string[];
}

export interface CentrifugeConvertInput {
  /** 离心机转子半径（cm），常见台式微量离心机约 8.5 cm */
  rotor_radius_cm: number;
  /** 输入 rpm 换算 ×g（与 rcf_xg 二选一） */
  rpm?: number;
  /** 输入 ×g 换算 rpm（与 rpm 二选一） */
  rcf_xg?: number;
}

export interface CentrifugeConvertResult {
  rotor_radius_cm: number;
  rpm: number;
  rcf_xg: number;
  formula: string;
  summary: string;
}

export interface OligoResuspensionItemInput {
  name: string;
  /** 干粉实得量（nmol） */
  nmol: number;
}

export interface OligoResuspensionInput {
  /** 目标母液浓度（μM），默认 100 μM */
  target_conc_um?: number;
  /** 分装份数（如 2 表示 A 份 / B 份对半分装），默认 2 */
  aliquot_count?: number;
  /** 待复溶的寡核苷酸/引物列表 */
  oligos: OligoResuspensionItemInput[];
}

export interface OligoResuspensionRow {
  name: string;
  nmol: number;
  water_ul: number;
  aliquot_ul: number;
  water_formatted: string;
  aliquot_formatted: string;
}

export interface OligoResuspensionResult {
  target_conc_um: number;
  aliquot_count: number;
  formula: string;
  rows: OligoResuspensionRow[];
  table_headers: string[];
  table_rows: string[][];
}

export function roundSmart(value: number): number {
  if (!Number.isFinite(value)) return 0;
  if (Math.abs(value) >= 100) return Math.round(value * 10) / 10;
  if (Math.abs(value) >= 1) return Math.round(value * 100) / 100;
  return Math.round(value * 1000) / 1000;
}

/**
 * 将微升 (μL) 格式化为实验员最易读的单位（≥ 1000 μL 自动转为 mL）
 */
export function formatVolumeUl(ul: number): string {
  const safe = Math.max(0, ul);
  if (safe >= 1000) {
    const ml = roundSmart(safe / 1000);
    return `${ml} mL`;
  }
  return `${roundSmart(safe)} μL`;
}

export function formatMassMg(mg: number): string {
  const safe = Math.max(0, mg);
  if (safe >= 1000) {
    return `${roundSmart(safe / 1000)} g`;
  }
  if (safe < 1 && safe > 0) {
    return `${roundSmart(safe * 1000)} μg`;
  }
  return `${roundSmart(safe)} mg`;
}

export function calculateReagentMix(input: ReagentMixInput): ReagentMixResult {
  if (!Number.isFinite(input.sample_count) || input.sample_count <= 0) {
    throw new Error("sample_count 必须为大于 0 的数字");
  }
  const overage = input.overage_percent ?? 10;
  if (!Number.isFinite(overage) || overage < 0 || overage > 200) {
    throw new Error("overage_percent 必须在 0 到 200 之间");
  }
  if (!Array.isArray(input.components) || input.components.length === 0) {
    throw new Error("components 不能为空");
  }

  const effectiveReactions = roundSmart(input.sample_count * (1 + overage / 100));
  const warnings: string[] = [];
  const calculated: CalculatedComponent[] = [];
  let sumPerSampleUl = 0;

  for (const comp of input.components) {
    let perSampleUl: number | undefined = comp.per_sample_ul;

    if (perSampleUl === undefined) {
      if (comp.dilution_factor && input.reaction_volume_ul) {
        if (comp.dilution_factor <= 0) {
          throw new Error(`组分「${comp.name}」的 dilution_factor 必须大于 0`);
        }
        perSampleUl = input.reaction_volume_ul / comp.dilution_factor;
      } else if (comp.stock_x && comp.final_x && input.reaction_volume_ul) {
        if (comp.stock_x <= 0 || comp.final_x <= 0 || comp.final_x > comp.stock_x) {
          throw new Error(`组分「${comp.name}」的母液倍数 (${comp.stock_x}) 与终倍数 (${comp.final_x}) 不合法`);
        }
        perSampleUl = (input.reaction_volume_ul * comp.final_x) / comp.stock_x;
      } else {
        throw new Error(
          `组分「${comp.name}」必须提供 per_sample_ul，或配合 reaction_volume_ul 提供 dilution_factor / (stock_x + final_x)`,
        );
      }
    }

    if (perSampleUl < 0) {
      throw new Error(`组分「${comp.name}」计算得到的体积为负数`);
    }

    const totalUl = perSampleUl * effectiveReactions;
    sumPerSampleUl += perSampleUl;

    if (totalUl > 0 && totalUl < 0.5) {
      warnings.push(
        `组分「${comp.name}」总移液体积仅 ${roundSmart(totalUl)} μL（< 0.5 μL），移液枪误差较大，建议先做中间梯度稀释！`,
      );
    }

    calculated.push({
      name: comp.name,
      per_sample_ul: roundSmart(perSampleUl),
      total_ul: roundSmart(totalUl),
      per_sample_formatted: formatVolumeUl(perSampleUl),
      total_formatted: formatVolumeUl(totalUl),
      notes: comp.notes,
    });
  }

  let totalMixUl = sumPerSampleUl * effectiveReactions;

  if (input.reaction_volume_ul !== undefined) {
    if (sumPerSampleUl > input.reaction_volume_ul + 1e-6) {
      warnings.push(
        `各组分单反应体积之和 (${roundSmart(sumPerSampleUl)} μL) 已超过设定的单反应总体积 (${input.reaction_volume_ul} μL)，请核对配方！`,
      );
    } else if (input.diluent_name) {
      const diluentPerSample = Math.max(0, input.reaction_volume_ul - sumPerSampleUl);
      const diluentTotal = diluentPerSample * effectiveReactions;
      calculated.push({
        name: input.diluent_name,
        per_sample_ul: roundSmart(diluentPerSample),
        total_ul: roundSmart(diluentTotal),
        per_sample_formatted: formatVolumeUl(diluentPerSample),
        total_formatted: formatVolumeUl(diluentTotal),
        notes: "补齐至终体积",
      });
      totalMixUl = input.reaction_volume_ul * effectiveReactions;
    }
  }

  const highlightParts = calculated.slice(0, 3).map((c) => `${c.total_formatted} ${c.name}`);
  const screenHighlight =
    calculated.length > 3
      ? `${highlightParts.join(" + ")} 等(${calculated.length}组分)`
      : highlightParts.join(" + ");

  return {
    sample_count: input.sample_count,
    overage_percent: overage,
    effective_reactions: effectiveReactions,
    reaction_volume_ul: input.reaction_volume_ul,
    total_mix_volume_ul: roundSmart(totalMixUl),
    total_mix_volume_formatted: formatVolumeUl(totalMixUl),
    components: calculated,
    screen_highlight: screenHighlight,
    warnings,
  };
}

export function calculateDilution(input: DilutionInput): DilutionResult {
  if (!Number.isFinite(input.final_volume_ul) || input.final_volume_ul <= 0) {
    throw new Error("final_volume_ul 必须大于 0");
  }
  const overage = input.overage_percent ?? 0;
  if (!Number.isFinite(overage) || overage < 0 || overage > 200) {
    throw new Error("overage_percent 必须在 0 到 200 之间");
  }

  let factor = input.dilution_factor;
  if (factor === undefined) {
    if (input.stock_conc !== undefined && input.target_conc !== undefined) {
      if (input.stock_conc <= 0 || input.target_conc <= 0) {
        throw new Error("stock_conc 和 target_conc 必须大于 0");
      }
      if (input.target_conc > input.stock_conc) {
        throw new Error("目标浓度不能大于母液浓度");
      }
      factor = input.stock_conc / input.target_conc;
    } else {
      throw new Error("必须提供 dilution_factor，或同时提供 stock_conc 与 target_conc");
    }
  }

  if (factor < 1) {
    throw new Error("稀释倍数必须 >= 1");
  }

  const preparedFinalUl = input.final_volume_ul * (1 + overage / 100);
  const stockUl = preparedFinalUl / factor;
  const diluentUl = Math.max(0, preparedFinalUl - stockUl);
  const diluentName = input.diluent_name || "缓冲液";
  const warnings: string[] = [];
  let serialSuggestion: SerialDilutionSuggestion | undefined;

  if (stockUl < 0.5) {
    // 自动给出可移液（>= 1 μL）的两步梯度稀释方案
    const step1Factor = factor >= 100 ? 100 : 10;
    const step2Factor = roundSmart(factor / step1Factor);
    const interStockUl = 1;
    const interDiluentUl = step1Factor - interStockUl;
    const step2TransferUl = roundSmart(preparedFinalUl / step2Factor);
    const step2DiluentUl = roundSmart(Math.max(0, preparedFinalUl - step2TransferUl));

    serialSuggestion = {
      step1_factor: step1Factor,
      step1_instruction: `第一步（1:${step1Factor} 中间液）：取 ${interStockUl} μL ${input.reagent_name} + ${formatVolumeUl(interDiluentUl)} ${diluentName} 混匀`,
      step2_factor: step2Factor,
      step2_instruction: `第二步（1:${step2Factor} 终配制）：取 ${formatVolumeUl(step2TransferUl)} 中间液 + ${formatVolumeUl(step2DiluentUl)} ${diluentName}`,
    };
    warnings.push(
      `一步法母液吸取量仅 ${roundSmart(stockUl)} μL（< 0.5 μL），误差大；已自动生成两步梯度稀释方案！`,
    );
  }

  const stockFmt = formatVolumeUl(stockUl);
  const diluentFmt = formatVolumeUl(diluentUl);
  const finalFmt = formatVolumeUl(preparedFinalUl);

  return {
    reagent_name: input.reagent_name,
    diluent_name: diluentName,
    dilution_factor: roundSmart(factor),
    prepared_final_volume_ul: roundSmart(preparedFinalUl),
    prepared_final_volume_formatted: finalFmt,
    stock_volume_ul: roundSmart(stockUl),
    stock_volume_formatted: stockFmt,
    diluent_volume_ul: roundSmart(diluentUl),
    diluent_volume_formatted: diluentFmt,
    screen_highlight: `加 ${stockFmt} ${input.reagent_name} + ${diluentFmt} ${diluentName}`,
    serial_dilution_suggestion: serialSuggestion,
    warnings,
  };
}

export function calculateMolarityRecipe(input: MolarityRecipeInput): MolarityRecipeResult {
  if (!Number.isFinite(input.molecular_weight_g_mol) || input.molecular_weight_g_mol <= 0) {
    throw new Error("molecular_weight_g_mol（分子量）必须大于 0");
  }
  if (!Number.isFinite(input.target_concentration) || input.target_concentration <= 0) {
    throw new Error("target_concentration（目标浓度）必须大于 0");
  }
  if (!Number.isFinite(input.final_volume_ml) || input.final_volume_ml <= 0) {
    throw new Error("final_volume_ml（终体积 mL）必须大于 0");
  }

  const unitMultiplier: Record<MolarityRecipeInput["concentration_unit"], number> = {
    M: 1,
    mM: 1e-3,
    uM: 1e-6,
    μM: 1e-6,
    nM: 1e-9,
  };
  const molPerL = input.target_concentration * unitMultiplier[input.concentration_unit];
  const volumeL = input.final_volume_ml / 1000;
  const massG = molPerL * volumeL * input.molecular_weight_g_mol;
  const massMg = massG * 1000;
  const solvent = input.solvent_name || "ddH2O";
  const warnings: string[] = [];

  if (massMg < 1) {
    warnings.push(`需称量质量仅 ${formatMassMg(massMg)}（< 1 mg），普通万分之一天平称量误差大，建议先配制更高浓度的母液再稀释！`);
  }

  const normalizedUnit = input.concentration_unit === "uM" ? "μM" : input.concentration_unit;
  const massFmt = formatMassMg(massMg);
  const concFmt = `${input.target_concentration} ${normalizedUnit}`;

  return {
    solute_name: input.solute_name,
    solvent_name: solvent,
    molecular_weight_g_mol: input.molecular_weight_g_mol,
    target_concentration_formatted: concFmt,
    final_volume_ml: input.final_volume_ml,
    mass_mg: roundSmart(massMg),
    mass_g: roundSmart(massG),
    mass_formatted: massFmt,
    instruction: `称取 ${massFmt} ${input.solute_name}，加入约 ${roundSmart(input.final_volume_ml * 0.8)} mL ${solvent} 充分溶解后定容至 ${input.final_volume_ml} mL`,
    warnings,
  };
}

export function calculateCentrifugeRcf(input: CentrifugeConvertInput): CentrifugeConvertResult {
  if (!Number.isFinite(input.rotor_radius_cm) || input.rotor_radius_cm <= 0) {
    throw new Error("rotor_radius_cm（转子半径 cm）必须大于 0");
  }
  const K = 1.118e-5;
  let rpm: number;
  let rcf: number;

  if (input.rpm !== undefined) {
    if (!Number.isFinite(input.rpm) || input.rpm <= 0) throw new Error("rpm 必须大于 0");
    rpm = Math.round(input.rpm);
    rcf = Math.round(K * input.rotor_radius_cm * rpm * rpm);
  } else if (input.rcf_xg !== undefined) {
    if (!Number.isFinite(input.rcf_xg) || input.rcf_xg <= 0) throw new Error("rcf_xg 必须大于 0");
    rcf = Math.round(input.rcf_xg);
    rpm = Math.round(Math.sqrt(rcf / (K * input.rotor_radius_cm)));
  } else {
    throw new Error("必须提供 rpm 或 rcf_xg 之一");
  }

  return {
    rotor_radius_cm: input.rotor_radius_cm,
    rpm,
    rcf_xg: rcf,
    formula: "RCF (×g) = 1.118 × 10⁻⁵ × r(cm) × rpm²",
    summary: `转子半径 ${input.rotor_radius_cm} cm：${rcf} ×g ≈ ${rpm} rpm`,
  };
}

/**
 * 寡核苷酸 / 引物干粉复溶与分装计算
 * 公式：V(μL) = 1000 × n(nmol) / C(μM)
 */
export function calculateOligoResuspension(input: OligoResuspensionInput): OligoResuspensionResult {
  const targetConc = input.target_conc_um ?? 100;
  const aliquots = Math.max(1, Math.round(input.aliquot_count ?? 2));
  if (!Number.isFinite(targetConc) || targetConc <= 0) {
    throw new Error("target_conc_um 必须大于 0");
  }
  if (!Array.isArray(input.oligos) || input.oligos.length === 0) {
    throw new Error("oligos 不能为空");
  }

  const rows: OligoResuspensionRow[] = input.oligos.map((o) => {
    if (!Number.isFinite(o.nmol) || o.nmol <= 0) {
      throw new Error(`「${o.name}」的干粉实得量 nmol 必须大于 0`);
    }
    const waterUl = Math.round(((1000 * o.nmol) / targetConc) * 100) / 100;
    const aliquotUl = Math.round((waterUl / aliquots) * 100) / 100;
    return {
      name: o.name,
      nmol: o.nmol,
      water_ul: waterUl,
      aliquot_ul: aliquotUl,
      water_formatted: `${waterUl.toFixed(2)} μL`,
      aliquot_formatted: aliquots === 2 ? `各 ${aliquotUl.toFixed(2)} μL` : `${aliquots} 份 × ${aliquotUl.toFixed(2)} μL`,
    };
  });

  const aliquotHeader = aliquots === 2 ? "A 份 / B 份" : `分装（${aliquots} 份）`;
  return {
    target_conc_um: targetConc,
    aliquot_count: aliquots,
    formula: "V(μL) = 1000 × n(nmol) / C(μM)",
    rows,
    table_headers: ["DNA / 引物", "干粉实得量", "干粉加水", aliquotHeader],
    table_rows: rows.map((r) => [r.name, `${r.nmol.toFixed(2)} nmol`, r.water_formatted, r.aliquot_formatted]),
  };
}

