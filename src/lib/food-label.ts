/**
 * 国标 GB 28050（预包装食品营养标签通则）与 GB 7718（配料表）确定性归一化与物理校验引擎。
 *
 * 核心原则：
 * - 视觉大模型仅负责从 1~2 张图片中提取「原始标签观测值」（不让大模型做心算乘除）；
 * - 所有 kJ -> kcal 换算、Atwater (4P+4C+9F) 千焦误标交叉纠偏、「每份 XXg -> 每 100g」折算、
 *   液态 100mL 对齐、自然量词（servingUnit）提炼、NRV% 隔离与质量守恒（P+C+F <= 103g）校验，
 *   均在本模块中由 TypeScript 纯函数确定性完成。
 */
import { round1 } from "./nutrition";

export const KJ_PER_KCAL = 4.184;
export const MACRO_MASS_LIMIT_PER_100G = 103;

export type FoodLabelSource = "nutrition_table" | "ingredients_estimate";
export type LabelBasisType = "per_100g" | "per_100ml" | "per_serving";
export type LabelEnergyUnit = "kJ" | "kcal";

export type RawFoodLabelObservation = {
  name?: unknown;
  brand?: unknown;
  barcode?: unknown;
  hasNutritionTable?: unknown;
  source?: unknown;
  basisType?: unknown;
  basisGrams?: unknown;
  servingLabel?: unknown;
  servingGrams?: unknown;
  servingUnit?: unknown;
  netWeightGrams?: unknown;
  energyValue?: unknown;
  calories?: unknown;
  energyUnit?: unknown;
  protein?: unknown;
  carbs?: unknown;
  fat?: unknown;
  sodium?: unknown;
  sodiumMg?: unknown;
  sodiumUnit?: unknown;
  dietaryFiber?: unknown;
  sugar?: unknown;
  ingredients?: unknown;
  ingredientsSummary?: unknown;
  warnings?: unknown;
};

export type FoodLabelDraftDto = {
  name: string;
  brand: string | null;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  servingGrams: number | null;
  servingUnit: string | null;
  sodiumMg: number | null;
  dietaryFiber: number | null;
  sugar: number | null;
  ingredients: string | null;
  ingredientsSummary: string | null;
  barcode: string | null;
  source: FoodLabelSource;
  basisNote: string;
  warnings: string[];
  existingFoodId: string | null;
};

export class FoodLabelParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FoodLabelParseError";
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function cleanControlChars(raw: string): string {
  return raw.replace(/[\x00-\x1F\x7F\u200B-\u200D\uFEFF]/g, "").replace(/\s+/g, " ").trim();
}

/**
 * 安全解析营养表数值：
 * - 自动识别「0」「未检出」「无」为 0；
 * - 识别国标零界限值（如 `< 0.5g`、`≤ 0.5g`）：阈值 <= 0.5 归零，较大界限（如 `< 2g`）取半值；
 * - 显式拦截以 `%` 结尾的 NRV% 营养素参考值百分比，防止误把右列 NRV% 当成克数；
 * - 剥离千分位逗号及黏连单位后缀（kJ, kcal, mg, g, mL 等）。
 */
export function parseLabelNumber(raw: unknown): number | null {
  if (raw == null || typeof raw === "boolean") return null;
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw !== "string") return null;

  const text = cleanControlChars(raw);
  if (!text) return null;

  // 严格拦截 NRV% 百分比列（如 "15%"、"8.5 % NRV"）
  if (/%|％|nrv/i.test(text)) return null;

  if (/^(0+(\.0+)?|未检出|无|不含|trace|nil|-|—)$/i.test(text)) {
    return 0;
  }

  const normalized = text.replace(/(?<=\d),(?=\d{3}(?:\D|$))/g, "");

  // 处理界限值表示（如 "<0.5g"、"< 0.5 g"、"≤0.3"）
  const thresholdMatch = normalized.match(
    /^[<＜≤]\s*(\d+(?:\.\d+)?)\s*(?:kj|kcal|cal|mg|g|ml|千焦|千卡|大卡|毫克|克|毫升)?$/i,
  );
  if (thresholdMatch) {
    const limit = Number(thresholdMatch[1]);
    if (!Number.isFinite(limit) || limit < 0) return null;
    return limit <= 0.5 ? 0 : round1(limit / 2);
  }

  const numericMatch = normalized.match(
    /^([+-]?(?:\d+\.?\d*|\.\d+))\s*(?:kj|kcal|cal|mg|g|ml|千焦|千卡|大卡|卡|毫克|克|毫升)?$/i,
  );
  if (!numericMatch) return null;

  const parsed = Number(numericMatch[1]);
  return Number.isFinite(parsed) ? parsed : null;
}

const GENERIC_MASS_UNITS = new Set([
  "g",
  "gram",
  "grams",
  "克",
  "ml",
  "毫升",
  "100g",
  "100ml",
  "份",
  "serving",
]);

/**
 * 从标签描述（如 `"每份：1袋(42g)"`、`servingUnit: "1片"`、`servingUnit: "袋"`）中提炼纯自然量词与单份克数。
 * 若量词仅为通用「份 / g / mL」，则 servingUnit 返回 null（交由前端默认展示 `1份 XXg`）。
 */
export function extractServingUnitAndGrams(input: {
  rawUnit?: unknown;
  rawLabel?: unknown;
  rawServingGrams?: unknown;
}): { servingUnit: string | null; extractedGrams: number | null } {
  let extractedGrams = parseLabelNumber(input.rawServingGrams);
  const candidates = [input.rawUnit, input.rawLabel]
    .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
    .map(cleanControlChars);

  let unitCandidate: string | null = null;

  for (const text of candidates) {
    // 尝试提取括号或尾随的克/毫升数字，例如 "每份1袋(65g)"、"1瓶 500mL"
    if (extractedGrams == null || extractedGrams <= 0) {
      const gramsMatch = text.match(/(\d+(?:\.\d+)?)\s*(?:g|ml|克|毫升)\b/i) ??
        text.match(/(\d+(?:\.\d+)?)\s*(?:g|ml|克|毫升)/i);
      if (gramsMatch) {
        const g = Number(gramsMatch[1]);
        if (Number.isFinite(g) && g >= 1 && g <= 5000) {
          extractedGrams = g;
        }
      }
    }

    if (!unitCandidate) {
      // 去掉 "每份"、冒号、括号内的克数说明以及前置数字 "1" / "一"
      let stripped = text
        .replace(/^每\s*(?:1|一)?\s*份[:：]?\s*/u, "")
        .replace(/[（(][^）)]*[）)]/gu, "")
        .replace(/\d+(?:\.\d+)?\s*(?:g|ml|克|毫升)/giu, "")
        .replace(/^(?:1|一)\s*/u, "")
        .replace(/[/／·\s:：,，]+/gu, "")
        .trim();

      if (stripped && !/^\d+$/.test(stripped)) {
        stripped = Array.from(stripped).slice(0, 16).join("");
        if (!GENERIC_MASS_UNITS.has(stripped.toLowerCase())) {
          unitCandidate = stripped;
        }
      }
    }
  }

  return {
    servingUnit: unitCandidate,
    extractedGrams:
      extractedGrams != null && extractedGrams >= 1 && extractedGrams <= 5000
        ? round1(extractedGrams)
        : null,
  };
}

function detectEnergyUnit(rawUnit: unknown, rawEnergyField: unknown): LabelEnergyUnit {
  const unitStr = typeof rawUnit === "string" ? rawUnit.trim().toLowerCase() : "";
  if (unitStr === "kj" || unitStr.includes("kj") || unitStr.includes("千焦") || unitStr.includes("焦")) {
    return "kJ";
  }
  if (
    unitStr === "kcal" ||
    unitStr.includes("kcal") ||
    unitStr.includes("千卡") ||
    unitStr.includes("大卡") ||
    unitStr.includes("cal")
  ) {
    return "kcal";
  }
  if (typeof rawEnergyField === "string") {
    const lower = rawEnergyField.toLowerCase();
    if (lower.includes("kj") || lower.includes("千焦")) return "kJ";
    if (lower.includes("kcal") || lower.includes("千卡") || lower.includes("大卡")) return "kcal";
  }
  // 国标 GB 28050 营养成分表强制以千焦（kJ）为单位，未显式声明 kcal 时需结合后续 Atwater 校验；此处默认先标 kJ 或 kcal：
  // 若未给任何单位线索，先暂记 kcal 并立即走下方 Atwater 交叉防呆自动纠偏 kJ。
  return "kcal";
}

function detectBasisType(rawBasis: unknown): LabelBasisType {
  if (typeof rawBasis !== "string") return "per_100g";
  const lower = rawBasis.trim().toLowerCase();
  if (lower === "per_serving" || lower.includes("serving") || lower.includes("份")) {
    return "per_serving";
  }
  if (lower === "per_100ml" || lower.includes("100ml") || lower.includes("毫升")) {
    return "per_100ml";
  }
  return "per_100g";
}

function cleanOptionalString(raw: unknown, maxLen: number): string | null {
  if (typeof raw !== "string") return null;
  const cleaned = cleanControlChars(raw);
  if (!cleaned || /^(null|none|n\/a|未知|无)$/i.test(cleaned)) return null;
  return Array.from(cleaned).slice(0, maxLen).join("");
}

function cleanBarcode(raw: unknown): string | null {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  const cleaned = String(raw).replace(/\s+/g, "").trim();
  if (!/^[0-9A-Za-z-]{6,32}$/.test(cleaned)) return null;
  return cleaned;
}

/** 从大模型返回文本中提取顶层 JSON 对象（容忍 ```json 围栏与 <think> 块）。 */
export function extractFoodLabelJsonObject(rawText: string): Record<string, unknown> {
  const withoutThink = rawText
    .replace(/^\uFEFF/, "")
    .replace(/<think\b[^>]*>[\s\S]*?<\/think\s*>/gi, " ")
    .trim();

  const fenced = withoutThink.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  const candidate = fenced ? fenced[1].trim() : withoutThink;
  const firstBrace = candidate.indexOf("{");
  const lastBrace = candidate.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) {
    throw new FoodLabelParseError("未能从图片中识别出有效的食品标签信息，请对准营养成分表或配料表重拍");
  }

  try {
    const parsed = JSON.parse(candidate.slice(firstBrace, lastBrace + 1));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // 进入失败兜底
  }
  throw new FoodLabelParseError("食品标签识别结果格式异常，请重试或手动填写");
}

/**
 * 将大模型提取的原始观测对象确定性归一化为每 100g 标准草稿 `FoodLabelDraftDto`。
 */
export function normalizeFoodLabelObservation(
  obs: RawFoodLabelObservation,
  options?: { existingFoodId?: string | null; fallbackHintName?: string },
): FoodLabelDraftDto {
  const warnings: string[] = [];
  if (Array.isArray(obs.warnings)) {
    for (const item of obs.warnings) {
      const w = cleanOptionalString(item, 120);
      if (w) warnings.push(w);
    }
  }

  const name =
    cleanOptionalString(obs.name, 100) ??
    cleanOptionalString(options?.fallbackHintName, 100) ??
    "未命名包装食品";
  const brand = cleanOptionalString(obs.brand, 100);
  const barcode = cleanBarcode(obs.barcode);
  const ingredients =
    cleanOptionalString(obs.ingredients, 1000) ??
    cleanOptionalString(obs.ingredientsSummary, 1000);
  const ingredientsSummary = ingredients
    ? Array.from(ingredients).slice(0, 200).join("")
    : null;

  const rawEnergyField = obs.energyValue ?? obs.calories;
  const rawEnergy = parseLabelNumber(rawEnergyField);
  const rawProtein = parseLabelNumber(obs.protein);
  const rawCarbs = parseLabelNumber(obs.carbs);
  const rawFat = parseLabelNumber(obs.fat);

  if (
    rawEnergy == null &&
    rawProtein == null &&
    rawCarbs == null &&
    rawFat == null
  ) {
    throw new FoodLabelParseError(
      "图片中未识别到营养成分表或配料信息，请拍清晰的营养成分表/配料表后再试",
    );
  }

  const explicitEstimate =
    obs.hasNutritionTable === false || obs.source === "ingredients_estimate";
  const source: FoodLabelSource = explicitEstimate
    ? "ingredients_estimate"
    : "nutrition_table";

  const { servingUnit, extractedGrams } = extractServingUnitAndGrams({
    rawUnit: obs.servingUnit,
    rawLabel: obs.servingLabel,
    rawServingGrams: obs.servingGrams,
  });
  const rawNetWeight = parseLabelNumber(obs.netWeightGrams);
  const netWeightGrams =
    rawNetWeight != null && rawNetWeight >= 1 && rawNetWeight <= 5000
      ? round1(rawNetWeight)
      : null;

  const basisType: LabelBasisType =
    source === "ingredients_estimate" ? "per_100g" : detectBasisType(obs.basisType);
  const rawBasisGrams = parseLabelNumber(obs.basisGrams) ?? extractedGrams;

  let scaleFactor = 1;
  let effectiveBasisGrams: number | null = null;
  let servingGrams: number | null = extractedGrams ?? netWeightGrams;

  if (basisType === "per_serving") {
    if (rawBasisGrams != null && rawBasisGrams > 0) {
      effectiveBasisGrams = round1(clamp(rawBasisGrams, 1, 5000));
      scaleFactor = 100 / effectiveBasisGrams;
      servingGrams = effectiveBasisGrams;
    } else {
      warnings.push(
        "营养表按“每份”标示但未识别到单份克数，暂按原值填入，请对照包装核对每 100g 数值",
      );
    }
  } else if (basisType === "per_100ml") {
    scaleFactor = 1;
    if (servingGrams == null && netWeightGrams != null) {
      servingGrams = netWeightGrams;
    }
  }

  const proteinUnclamped = Math.max(0, (rawProtein ?? 0) * scaleFactor);
  const carbsUnclamped = Math.max(0, (rawCarbs ?? 0) * scaleFactor);
  const fatUnclamped = Math.max(0, (rawFat ?? 0) * scaleFactor);

  const protein100 = round1(proteinUnclamped);
  const carbs100 = round1(carbsUnclamped);
  const fat100 = round1(fatUnclamped);

  // Atwater 宏量理论热量（每 100g）
  const macroKcal = 4 * protein100 + 4 * carbs100 + 9 * fat100;
  let effectiveUnit: LabelEnergyUnit = detectEnergyUnit(obs.energyUnit, rawEnergyField);
  let calories100: number;

  if (rawEnergy == null || rawEnergy < 0) {
    calories100 = round1(macroKcal);
    warnings.push("未清晰识别到能量数值，已按三大宏量营养素自动折算热量，请核对");
  } else {
    const scaledRawEnergy = rawEnergy * scaleFactor;
    if (effectiveUnit === "kJ") {
      // 防反向误标：若模型标了 kJ，但原始能量与宏量 kcal 高度吻合（偏差 <= 12%）且除以 4.184 后远低于理论热量
      const kjConverted = scaledRawEnergy / KJ_PER_KCAL;
      if (
        macroKcal >= 40 &&
        Math.abs(scaledRawEnergy - macroKcal) / macroKcal <= 0.12 &&
        kjConverted < macroKcal * 0.4
      ) {
        effectiveUnit = "kcal";
        calories100 = round1(scaledRawEnergy);
        warnings.push("检测到能量值已为千卡（kcal），未重复除以 4.184，请对照原图确认");
      } else {
        calories100 = round1(kjConverted);
      }
    } else {
      // 声明为 kcal 时执行 Atwater 交叉防呆：拦截国标千焦（kJ）被误当成千卡（kcal）的高频痛点！
      const kjCandidate = scaledRawEnergy / KJ_PER_KCAL;
      const withinAtwaterBand =
        macroKcal > 5 &&
        scaledRawEnergy > 1.8 * macroKcal &&
        Math.abs(kjCandidate - macroKcal) / macroKcal <= 0.25;

      if (withinAtwaterBand) {
        effectiveUnit = "kJ";
        calories100 = round1(kjCandidate);
        warnings.push("检测到能量值疑似为千焦（kJ），已自动换算为千卡（kcal），请核对");
      } else {
        calories100 = round1(scaledRawEnergy);
      }
    }
  }

  // 质量守恒硬校验：每 100g 食物中 P + C + F 物理总质量不应超过 103g（留 3g 国标修约容差）
  const macroMassSum = round1(protein100 + carbs100 + fat100);
  if (macroMassSum > MACRO_MASS_LIMIT_PER_100G) {
    warnings.push(
      `三大营养素合计（${macroMassSum}g）超出每 100g 物理上限，请核对小数点或每份克数`,
    );
  }

  // 钠（mg）、膳食纤维（g）、糖（g）同步按 scaleFactor 折算至每 100g
  const rawSodium = parseLabelNumber(obs.sodiumMg ?? obs.sodium);
  let sodiumMg: number | null = null;
  if (rawSodium != null && rawSodium >= 0) {
    const sodiumUnitStr =
      typeof obs.sodiumUnit === "string" ? obs.sodiumUnit.trim().toLowerCase() : "";
    const rawSodiumStr =
      typeof (obs.sodiumMg ?? obs.sodium) === "string"
        ? String(obs.sodiumMg ?? obs.sodium).toLowerCase()
        : "";
    const isGramUnit =
      (sodiumUnitStr === "g" || sodiumUnitStr === "克") ||
      (!sodiumUnitStr && /\d\s*(?:g|克)\b/i.test(rawSodiumStr) && !/mg|毫克/i.test(rawSodiumStr));
    const sodiumInMg = isGramUnit ? rawSodium * 1000 : rawSodium;
    sodiumMg = round1(clamp(sodiumInMg * scaleFactor, 0, 100_000));
  }

  const rawFiber = parseLabelNumber(obs.dietaryFiber);
  const dietaryFiber =
    rawFiber != null && rawFiber >= 0
      ? round1(clamp(rawFiber * scaleFactor, 0, 100))
      : null;

  const rawSugar = parseLabelNumber(obs.sugar);
  const sugar =
    rawSugar != null && rawSugar >= 0
      ? round1(clamp(rawSugar * scaleFactor, 0, 200))
      : null;

  let basisNote: string;
  if (source === "ingredients_estimate") {
    basisNote = "未见营养成分表，已按配料排序估算每 100g 营养，请核对";
  } else if (basisType === "per_serving" && effectiveBasisGrams != null) {
    const energyLabel =
      rawEnergy != null ? `（${round1(rawEnergy)} ${effectiveUnit}）` : "";
    const unitPrefix = servingUnit ? `1${servingUnit} ` : "";
    basisNote = `营养成分表提取 · 已由每份 ${unitPrefix}${effectiveBasisGrams}g${energyLabel}折算为每 100g 基准`;
  } else if (basisType === "per_100ml") {
    const energyLabel =
      rawEnergy != null ? `（${round1(rawEnergy)} ${effectiveUnit}/100mL）` : "";
    basisNote = `营养成分表提取 · 液态饮品已按 100mL ≈ 100g 折算${energyLabel}`;
  } else if (effectiveUnit === "kJ" && rawEnergy != null) {
    basisNote = `营养成分表提取 · 已由每 100g（${round1(rawEnergy)} kJ）换算为千卡`;
  } else {
    basisNote = "营养成分表提取 · 每 100g 标准基准";
  }

  return {
    name,
    brand,
    calories: round1(clamp(calories100, 0, 2000)),
    protein: round1(clamp(protein100, 0, 200)),
    carbs: round1(clamp(carbs100, 0, 200)),
    fat: round1(clamp(fat100, 0, 200)),
    servingGrams:
      servingGrams != null ? round1(clamp(servingGrams, 1, 5000)) : null,
    servingUnit,
    sodiumMg,
    dietaryFiber,
    sugar,
    ingredients,
    ingredientsSummary,
    barcode,
    source,
    basisNote,
    warnings: [...new Set(warnings)],
    existingFoodId: options?.existingFoodId ?? null,
  };
}
