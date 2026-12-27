import { z } from "zod";
import { isValidDateStr, shiftDate } from "./date";

export const WORKOUT_EXERCISE_STATUSES = ["active", "archived"] as const;
export type WorkoutExerciseStatus = (typeof WORKOUT_EXERCISE_STATUSES)[number];

export const WORKOUT_MODES = ["sets", "duration"] as const;
export type WorkoutMode = (typeof WORKOUT_MODES)[number];

export const WORKOUT_INTENSITIES = ["easy", "moderate", "hard"] as const;
export type WorkoutIntensity = (typeof WORKOUT_INTENSITIES)[number];

export const WORKOUT_MAX_SETS = 30;
export const WORKOUT_MIN_WEIGHT_KG = 0;
export const WORKOUT_MAX_WEIGHT_KG = 1000;
export const WORKOUT_MAX_REPS = 200;
export const WORKOUT_MIN_DURATION_MINUTES = 1;
export const WORKOUT_MAX_DURATION_MINUTES = 600;
export const WORKOUT_MIN_CALORIES_KCAL = 1;
export const WORKOUT_MAX_CALORIES_KCAL = 5000;

export type WorkoutSet = {
  weightKg: number;
  reps: number;
};

export type WorkoutExercise = {
  id: string;
  name: string;
  note: string | null;
  mode: WorkoutMode;
  status: WorkoutExerciseStatus;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
};

export type WorkoutLogMetrics = {
  setCount: number;
  totalReps: number;
  maxWeightKg: number;
  totalVolumeKg: number;
};

export type WorkoutComparison = {
  /** 是否为该动作的首条有效记录（旧快照缺少动作标识时也无对比基准）。 */
  isFirstRecord: boolean;
  previousDate: string | null;
  previousVolumeKg: number | null;
  previousMaxWeightKg: number | null;
  previousTotalReps: number | null;
  previousSetCount: number | null;
  volumeDeltaKg: number | null;
  volumeDeltaPct: number | null;
  maxWeightDeltaKg: number | null;
  repsDelta: number | null;
  setCountDelta: number | null;
  /** 严格大于该动作此前所有历史记录的单次总容量（首次记录不算新高）。 */
  isVolumePr: boolean;
  /** 严格大于该动作此前所有历史记录的最大重量（首次记录不算新高）。 */
  isMaxWeightPr: boolean;
  /** 按时长模式：上一次记录的分钟数与差值。 */
  previousDurationMinutes: number | null;
  durationDeltaMinutes: number | null;
  /** 严格大于该项目此前所有历史记录的单次时长（不计入力量周 PR 计数）。 */
  isDurationPr: boolean;
  /** 双模式通用可选手动消耗热量对比。 */
  previousCaloriesKcal: number | null;
  caloriesDeltaKcal: number | null;
};

export type WorkoutLogEntry = {
  id: string;
  exerciseId: string | null;
  exerciseName: string;
  exerciseArchived: boolean;
  date: string;
  timeZone: string;
  mode: WorkoutMode;
  sets: WorkoutSet[];
  setCount: number;
  totalReps: number;
  maxWeightKg: number;
  totalVolumeKg: number;
  durationMinutes: number | null;
  intensity: WorkoutIntensity | null;
  caloriesKcal: number | null;
  note: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  comparison: WorkoutComparison;
};

export type WorkoutPreviousHint = {
  logId: string;
  date: string;
  mode: WorkoutMode;
  sets: WorkoutSet[];
  setCount: number;
  totalReps: number;
  maxWeightKg: number;
  totalVolumeKg: number;
  durationMinutes: number | null;
  intensity: WorkoutIntensity | null;
  caloriesKcal: number | null;
};

export type WorkoutRecentDay = {
  date: string;
  exerciseCount: number;
  totalSets: number;
  totalVolumeKg: number;
  totalDurationMinutes: number;
  totalCaloriesKcal: number | null;
};

export type WorkoutWeekSummary = {
  weekStart: string;
  weekEnd: string;
  trainingDays: number;
  exerciseCheckins: number;
  setsCheckins: number;
  durationCheckins: number;
  totalSets: number;
  totalVolumeKg: number;
  totalDurationMinutes: number;
  totalCaloriesKcal: number | null;
  prCount: number;
};

export type WorkoutWeekReview = {
  weekStart: string;
  weekEnd: string;
  previousWeekStart: string;
  previousWeekEnd: string;
  current: WorkoutWeekSummary;
  previous: WorkoutWeekSummary;
  entries: WorkoutLogEntry[];
};

export type WorkoutDashboard = {
  date: string;
  today: string;
  timeZone: string;
  exercises: WorkoutExercise[];
  dayLogs: WorkoutLogEntry[];
  previousByExercise: Record<string, WorkoutPreviousHint>;
  recentDays: WorkoutRecentDay[];
  weekReview: WorkoutWeekReview;
};

export type WorkoutBestRecord = {
  valueKg: number;
  date: string;
  logId: string;
};

export type WorkoutDurationBestRecord = {
  valueMinutes: number;
  date: string;
  logId: string;
};

export type WorkoutExerciseDetail = {
  exercise: WorkoutExercise;
  summary: {
    totalSessions: number;
    totalSets: number;
    totalDurationMinutes: number;
    totalCaloriesKcal: number | null;
    bestVolume: WorkoutBestRecord | null;
    bestMaxWeight: WorkoutBestRecord | null;
    bestDuration: WorkoutDurationBestRecord | null;
    latestComparison: WorkoutComparison | null;
  };
  /** 按业务日期倒序排列，最新一次在前。 */
  history: WorkoutLogEntry[];
};

export type WorkoutExerciseTemplate = {
  name: string;
  note: string | null;
  mode: WorkoutMode;
  category: "mindBody" | "cardio" | "strength";
};

export const WORKOUT_EXERCISE_TEMPLATES: WorkoutExerciseTemplate[] = [
  // 身心与拉伸（按时长，无组间歇）
  { name: "流瑜伽", note: "身心柔韧", mode: "duration", category: "mindBody" },
  { name: "阴瑜伽", note: "深度放松", mode: "duration", category: "mindBody" },
  { name: "普拉提核心", note: "垫上核心", mode: "duration", category: "mindBody" },
  { name: "练后拉伸", note: "全身放松", mode: "duration", category: "mindBody" },
  { name: "平板支撑", note: "静态核心", mode: "duration", category: "mindBody" },
  // 有氧燃脂（按时长，无组间歇）
  { name: "户外慢跑", note: "有氧耐力", mode: "duration", category: "cardio" },
  { name: "室内骑行", note: "有氧燃脂", mode: "duration", category: "cardio" },
  { name: "跳绳", note: "高效燃脂", mode: "duration", category: "cardio" },
  { name: "游泳", note: "全身有氧", mode: "duration", category: "cardio" },
  // 力量与自重（按组次）
  { name: "杠铃平板卧推", note: "杠铃总重", mode: "sets", category: "strength" },
  { name: "哑铃上斜卧推", note: "单只哑铃", mode: "sets", category: "strength" },
  { name: "坐姿推胸机", note: "固定器械", mode: "sets", category: "strength" },
  { name: "高位下拉", note: "固定器械", mode: "sets", category: "strength" },
  { name: "坐姿划船", note: "固定器械", mode: "sets", category: "strength" },
  { name: "杠铃划船", note: "杠铃总重", mode: "sets", category: "strength" },
  { name: "杠铃深蹲", note: "杠铃总重", mode: "sets", category: "strength" },
  { name: "倒蹬机", note: "固定器械", mode: "sets", category: "strength" },
  { name: "罗马尼亚硬拉", note: "杠铃总重", mode: "sets", category: "strength" },
  { name: "坐姿哑铃推举", note: "单只哑铃", mode: "sets", category: "strength" },
  { name: "哑铃侧平举", note: "单只哑铃", mode: "sets", category: "strength" },
  { name: "哑铃弯举", note: "单只哑铃", mode: "sets", category: "strength" },
  { name: "引体向上", note: "自重", mode: "sets", category: "strength" },
  { name: "俯卧撑", note: "自重", mode: "sets", category: "strength" },
];

export const WORKOUT_INTENSITY_LABELS: Record<WorkoutIntensity, string> = {
  easy: "轻松舒展",
  moderate: "适中充实",
  hard: "暴汗燃脂",
};

export function formatIntensityCn(intensity: WorkoutIntensity | null | undefined): string | null {
  return intensity ? WORKOUT_INTENSITY_LABELS[intensity] : null;
}

export function formatDurationMinutes(minutes: number): string {
  return `${Math.trunc(minutes)} 分钟`;
}

export function formatCaloriesKcal(kcal: number): string {
  return `${Math.trunc(kcal).toLocaleString("zh-CN")} kcal`;
}

export function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

export function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

export function formatKg(value: number): string {
  return round2(value).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
}

export function formatVolumeKg(value: number): string {
  return round2(value).toLocaleString("zh-CN", { maximumFractionDigits: 2 });
}

export function formatSignedKg(value: number): string {
  const rounded = round2(value);
  if (rounded > 0) return `+${formatKg(rounded)} kg`;
  if (rounded < 0) return `-${formatKg(Math.abs(rounded))} kg`;
  return "持平";
}

export function formatSignedInt(value: number, unit: string): string {
  if (value > 0) return `+${value} ${unit}`;
  if (value < 0) return `-${Math.abs(value)} ${unit}`;
  return "持平";
}

export function formatSetsCompact(sets: WorkoutSet[]): string {
  return sets
    .map((s) => (s.weightKg === 0 ? `自重×${s.reps}` : `${formatKg(s.weightKg)}×${s.reps}`))
    .join(" · ");
}

/** 业务日期对应的星期索引：0=周一 … 6=周日。 */
export function weekdayIndexOf(dateStr: string): number {
  const d = new Date(`${dateStr}T00:00:00Z`);
  return (d.getUTCDay() + 6) % 7;
}

/** 返回任意日期所在自然周（周一～周日）的起止日期。 */
export function getWeekRange(dateStr: string): { weekStart: string; weekEnd: string } {
  const offset = weekdayIndexOf(dateStr);
  const weekStart = shiftDate(dateStr, -offset);
  const weekEnd = shiftDate(weekStart, 6);
  return { weekStart, weekEnd };
}

export function formatWeekRangeCn(weekStart: string, weekEnd: string): string {
  const start = new Date(`${weekStart}T00:00:00Z`);
  const end = new Date(`${weekEnd}T00:00:00Z`);
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  const s = `${start.getUTCMonth() + 1}月${start.getUTCDate()}日`;
  const e = `${end.getUTCMonth() + 1}月${end.getUTCDate()}日`;
  if (!sameYear) {
    return `${start.getUTCFullYear()}年${s} – ${end.getUTCFullYear()}年${e}`;
  }
  return `${s} – ${e}`;
}

export function computeWorkoutMetrics(sets: WorkoutSet[]): WorkoutLogMetrics {
  let totalReps = 0;
  let maxWeightKg = 0;
  let totalVolumeKg = 0;
  for (const item of sets) {
    const weight = round2(item.weightKg);
    const reps = Math.trunc(item.reps);
    totalReps += reps;
    if (weight > maxWeightKg) maxWeightKg = weight;
    totalVolumeKg += weight * reps;
  }
  return {
    setCount: sets.length,
    totalReps,
    maxWeightKg: round2(maxWeightKg),
    totalVolumeKg: round2(totalVolumeKg),
  };
}

export function emptyComparison(): WorkoutComparison {
  return {
    isFirstRecord: true,
    previousDate: null,
    previousVolumeKg: null,
    previousMaxWeightKg: null,
    previousTotalReps: null,
    previousSetCount: null,
    volumeDeltaKg: null,
    volumeDeltaPct: null,
    maxWeightDeltaKg: null,
    repsDelta: null,
    setCountDelta: null,
    isVolumePr: false,
    isMaxWeightPr: false,
    previousDurationMinutes: null,
    durationDeltaMinutes: null,
    isDurationPr: false,
    previousCaloriesKcal: null,
    caloriesDeltaKcal: null,
  };
}

type ComparableLog = {
  id: string;
  date: string;
  createdAt: string | Date;
  mode?: WorkoutMode;
  totalVolumeKg: number;
  maxWeightKg: number;
  totalReps: number;
  setCount: number;
  durationMinutes?: number | null;
  caloriesKcal?: number | null;
};

export type WorkoutComparisonBaseline = {
  previous: Pick<
    ComparableLog,
    "date" | "mode" | "totalVolumeKg" | "maxWeightKg" | "totalReps" | "setCount" | "durationMinutes" | "caloriesKcal"
  >;
  bestVolumeKg: number;
  bestMaxWeightKg: number;
  bestDurationMinutes?: number | null;
};

function sortKeyTime(value: string | Date): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/**
 * 计算同一项目全部有效记录的“较上次对比”与“历史新高”。
 * 首次记录作为基准不标新高；后续严格超过此前所有历史记录时标记新高。
 */
export function computeExerciseComparisons(
  logs: ComparableLog[],
  baseline?: WorkoutComparisonBaseline,
): Map<string, WorkoutComparison> {
  const ordered = [...logs].sort((a, b) => {
    if (a.date !== b.date) return a.date.localeCompare(b.date);
    const timeDiff = sortKeyTime(a.createdAt) - sortKeyTime(b.createdAt);
    if (timeDiff !== 0) return timeDiff;
    return a.id.localeCompare(b.id);
  });

  const result = new Map<string, WorkoutComparison>();
  let prev = baseline?.previous;
  let bestVolumeSoFar = baseline?.bestVolumeKg ?? -Infinity;
  let bestMaxWeightSoFar = baseline?.bestMaxWeightKg ?? -Infinity;
  let bestDurationSoFar = baseline?.bestDurationMinutes ?? -Infinity;

  for (const curr of ordered) {
    const mode: WorkoutMode = curr.mode ?? "sets";
    const currVol = round2(curr.totalVolumeKg);
    const currMax = round2(curr.maxWeightKg);
    const currDur = curr.durationMinutes ?? null;
    const currCal = curr.caloriesKcal ?? null;

    if (!prev) {
      result.set(curr.id, emptyComparison());
      if (mode === "sets") {
        bestVolumeSoFar = currVol;
        bestMaxWeightSoFar = currMax;
      } else if (currDur !== null) {
        bestDurationSoFar = currDur;
      }
      prev = curr;
      continue;
    }

    const prevCal = prev.caloriesKcal ?? null;
    const caloriesDeltaKcal =
      currCal !== null && prevCal !== null ? currCal - prevCal : null;

    if (mode === "duration") {
      const prevDur = prev.durationMinutes ?? null;
      const durationDeltaMinutes =
        currDur !== null && prevDur !== null ? currDur - prevDur : null;
      const isDurationPr = currDur !== null && bestDurationSoFar !== -Infinity && currDur > bestDurationSoFar;
      if (currDur !== null && currDur > bestDurationSoFar) {
        bestDurationSoFar = currDur;
      }

      result.set(curr.id, {
        isFirstRecord: false,
        previousDate: prev.date,
        previousVolumeKg: null,
        previousMaxWeightKg: null,
        previousTotalReps: null,
        previousSetCount: null,
        volumeDeltaKg: null,
        volumeDeltaPct: null,
        maxWeightDeltaKg: null,
        repsDelta: null,
        setCountDelta: null,
        isVolumePr: false,
        isMaxWeightPr: false,
        previousDurationMinutes: prevDur,
        durationDeltaMinutes,
        isDurationPr,
        previousCaloriesKcal: prevCal,
        caloriesDeltaKcal,
      });
      prev = curr;
      continue;
    }

    const prevVol = round2(prev.totalVolumeKg);
    const prevMax = round2(prev.maxWeightKg);
    const volumeDeltaKg = round2(currVol - prevVol);
    const volumeDeltaPct =
      prevVol > 0 ? round1(((currVol - prevVol) / prevVol) * 100) : null;
    const maxWeightDeltaKg = round2(currMax - prevMax);
    const repsDelta = curr.totalReps - prev.totalReps;
    const setCountDelta = curr.setCount - prev.setCount;
    const isVolumePr = currVol > bestVolumeSoFar;
    const isMaxWeightPr = currMax > bestMaxWeightSoFar;

    if (isVolumePr) bestVolumeSoFar = currVol;
    if (isMaxWeightPr) bestMaxWeightSoFar = currMax;

    result.set(curr.id, {
      isFirstRecord: false,
      previousDate: prev.date,
      previousVolumeKg: prevVol,
      previousMaxWeightKg: prevMax,
      previousTotalReps: prev.totalReps,
      previousSetCount: prev.setCount,
      volumeDeltaKg,
      volumeDeltaPct,
      maxWeightDeltaKg,
      repsDelta,
      setCountDelta,
      isVolumePr,
      isMaxWeightPr,
      previousDurationMinutes: null,
      durationDeltaMinutes: null,
      isDurationPr: false,
      previousCaloriesKcal: prevCal,
      caloriesDeltaKcal,
    });
    prev = curr;
  }

  return result;
}

type WeekSummaryEntry = Pick<WorkoutLogEntry, "date" | "setCount" | "totalVolumeKg"> & {
  mode?: WorkoutMode;
  durationMinutes?: number | null;
  caloriesKcal?: number | null;
  comparison: Pick<WorkoutComparison, "isVolumePr" | "isMaxWeightPr">;
};

export function buildWeekSummary(
  weekStart: string,
  weekEnd: string,
  entries: WeekSummaryEntry[],
): WorkoutWeekSummary {
  const days = new Set<string>();
  let setsCheckins = 0;
  let durationCheckins = 0;
  let totalSets = 0;
  let totalVolumeKg = 0;
  let totalDurationMinutes = 0;
  let totalCalories = 0;
  let hasCalories = false;
  let prCount = 0;

  for (const entry of entries) {
    days.add(entry.date);
    const mode: WorkoutMode = entry.mode ?? "sets";
    if (mode === "duration") {
      durationCheckins += 1;
      totalDurationMinutes += entry.durationMinutes ?? 0;
    } else {
      setsCheckins += 1;
      totalSets += entry.setCount;
      totalVolumeKg += entry.totalVolumeKg;
      if (entry.comparison.isVolumePr || entry.comparison.isMaxWeightPr) {
        prCount += 1;
      }
    }
    if (entry.caloriesKcal !== null && entry.caloriesKcal !== undefined) {
      totalCalories += entry.caloriesKcal;
      hasCalories = true;
    }
  }

  return {
    weekStart,
    weekEnd,
    trainingDays: days.size,
    exerciseCheckins: entries.length,
    setsCheckins,
    durationCheckins,
    totalSets,
    totalVolumeKg: round2(totalVolumeKg),
    totalDurationMinutes,
    totalCaloriesKcal: hasCalories ? totalCalories : null,
    prCount,
  };
}

type RecentDayLog = Pick<WorkoutLogEntry, "date" | "setCount" | "totalVolumeKg"> & {
  durationMinutes?: number | null;
  caloriesKcal?: number | null;
};

export function summarizeWorkoutDays(
  dates: string[],
  logs: RecentDayLog[],
): WorkoutRecentDay[] {
  const map = new Map<
    string,
    {
      exerciseCount: number;
      totalSets: number;
      totalVolumeKg: number;
      totalDurationMinutes: number;
      totalCalories: number;
      hasCalories: boolean;
    }
  >();

  for (const log of logs) {
    const current = map.get(log.date) ?? {
      exerciseCount: 0,
      totalSets: 0,
      totalVolumeKg: 0,
      totalDurationMinutes: 0,
      totalCalories: 0,
      hasCalories: false,
    };
    current.exerciseCount += 1;
    current.totalSets += log.setCount;
    current.totalVolumeKg = round2(current.totalVolumeKg + log.totalVolumeKg);
    current.totalDurationMinutes += log.durationMinutes ?? 0;
    if (log.caloriesKcal !== null && log.caloriesKcal !== undefined) {
      current.totalCalories += log.caloriesKcal;
      current.hasCalories = true;
    }
    map.set(log.date, current);
  }

  return dates.map((date) => {
    const agg = map.get(date);
    return {
      date,
      exerciseCount: agg?.exerciseCount ?? 0,
      totalSets: agg?.totalSets ?? 0,
      totalVolumeKg: agg?.totalVolumeKg ?? 0,
      totalDurationMinutes: agg?.totalDurationMinutes ?? 0,
      totalCaloriesKcal: agg?.hasCalories ? agg.totalCalories : null,
    };
  });
}

/* ───────────────────────────── Zod 校验 Schema ───────────────────────────── */

function optionalNote(maxLength: number, label: string) {
  return z
    .string()
    .trim()
    .max(maxLength, `${label}最多 ${maxLength} 字`)
    .nullable()
    .optional()
    .transform((value) => (value && value.length > 0 ? value : null));
}

export const workoutSetSchema = z
  .object({
    weightKg: z
      .number({ message: "重量必须为数字" })
      .finite("重量必须为有效数字")
      .gte(WORKOUT_MIN_WEIGHT_KG, "重量不能小于 0 kg")
      .lte(WORKOUT_MAX_WEIGHT_KG, `单组重量不能超过 ${WORKOUT_MAX_WEIGHT_KG} kg`)
      .refine((v) => v === round2(v), "重量最多保留两位小数")
      .transform((v) => (v === 0 ? 0 : v)),
    reps: z
      .number({ message: "次数必须为整数" })
      .int("次数必须为整数")
      .min(1, "每组至少 1 次")
      .max(WORKOUT_MAX_REPS, `每组最多 ${WORKOUT_MAX_REPS} 次`),
  })
  .strict();

export const workoutSetsSchema = z
  .array(workoutSetSchema)
  .min(1, "请至少记录 1 组")
  .max(WORKOUT_MAX_SETS, `单次动作最多记录 ${WORKOUT_MAX_SETS} 组`);

export const workoutDurationMinutesSchema = z
  .number({ message: "训练时长必须为整数" })
  .int("训练时长必须为整数")
  .min(WORKOUT_MIN_DURATION_MINUTES, `训练时长至少 ${WORKOUT_MIN_DURATION_MINUTES} 分钟`)
  .max(WORKOUT_MAX_DURATION_MINUTES, `训练时长最多 ${WORKOUT_MAX_DURATION_MINUTES} 分钟`);

export const workoutIntensitySchema = z.enum(WORKOUT_INTENSITIES, {
  message: "体感强度不合法",
});

export const workoutCaloriesSchema = z
  .number({ message: "消耗热量必须为整数" })
  .int("消耗热量必须为整数")
  .min(WORKOUT_MIN_CALORIES_KCAL, `消耗热量至少 ${WORKOUT_MIN_CALORIES_KCAL} kcal`)
  .max(WORKOUT_MAX_CALORIES_KCAL, `消耗热量最多 ${WORKOUT_MAX_CALORIES_KCAL} kcal`);

export const workoutModeSchema = z.enum(WORKOUT_MODES, {
  message: "训练模式不合法",
});

export const workoutQuickExerciseSchema = z
  .object({
    name: z.string().trim().min(1, "请填写项目名称").max(100, "项目名称最多 100 字"),
    mode: workoutModeSchema,
    note: optionalNote(255, "备注"),
  })
  .strict();

export const workoutExerciseCreateSchema = z
  .object({
    requestId: z.string().uuid("提交编号不合法").optional(),
    name: z.string().trim().min(1, "请填写项目名称").max(100, "项目名称最多 100 字"),
    note: optionalNote(255, "备注"),
    mode: workoutModeSchema.optional().default("sets"),
  })
  .strict();

export const workoutExercisePatchSchema = z
  .object({
    name: z.string().trim().min(1, "请填写项目名称").max(100, "项目名称最多 100 字").optional(),
    note: optionalNote(255, "备注").optional(),
    mode: workoutModeSchema.optional(),
    status: z.enum(WORKOUT_EXERCISE_STATUSES, { message: "项目状态不合法" }).optional(),
    sortOrder: z.number().int("排序值必须为整数").min(0).max(10000).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "至少修改一项内容");

export const workoutExerciseReorderSchema = z
  .object({
    exerciseIds: z
      .array(z.string().uuid("项目编号不合法"))
      .min(1, "请提供至少一个项目编号")
      .max(200, "项目数量超出限制")
      .refine((ids) => new Set(ids).size === ids.length, "排序列表中存在重复项目"),
  })
  .strict();

export type WorkoutQuickExerciseInput = z.infer<typeof workoutQuickExerciseSchema>;

export type WorkoutLogCreatePayload = {
  exerciseId?: string;
  quickExercise?: WorkoutQuickExerciseInput;
  date: string;
  mode: WorkoutMode;
  sets: WorkoutSet[];
  durationMinutes: number | null;
  intensity: WorkoutIntensity | null;
  caloriesKcal: number | null;
  note: string | null;
};

export type WorkoutLogUpdatePayload = {
  mode: WorkoutMode;
  sets: WorkoutSet[];
  durationMinutes: number | null;
  intensity: WorkoutIntensity | null;
  /** undefined 表示旧客户端未提交该字段（服务端保留原值）；null 表示显式清空。 */
  caloriesKcal: number | null | undefined;
  note: string | null;
};

export function workoutLogSchemas(today: string) {
  const dateField = z
    .string()
    .refine(isValidDateStr, "请填写有效日期 YYYY-MM-DD")
    .refine((value) => value <= today, "不能记录未来日期");

  const createPayload = z
    .object({
      exerciseId: z.string().uuid("项目编号不合法").optional(),
      quickExercise: workoutQuickExerciseSchema.optional(),
      date: dateField,
      mode: workoutModeSchema.optional(),
      sets: z.array(workoutSetSchema).max(WORKOUT_MAX_SETS, `单次动作最多记录 ${WORKOUT_MAX_SETS} 组`).optional(),
      durationMinutes: workoutDurationMinutesSchema.nullable().optional(),
      intensity: workoutIntensitySchema.nullable().optional(),
      caloriesKcal: workoutCaloriesSchema.nullable().optional(),
      note: optionalNote(300, "备注"),
    })
    .strict()
    .superRefine((data, ctx) => {
      const hasExerciseId = Boolean(data.exerciseId);
      const hasQuick = Boolean(data.quickExercise);
      if (hasExerciseId === hasQuick) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: hasExerciseId ? ["quickExercise"] : ["exerciseId"],
          message: "必须且只能指定已有项目编号或一步直记项目信息",
        });
        return;
      }

      if (data.quickExercise && data.mode && data.mode !== data.quickExercise.mode) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["mode"],
          message: "打卡模式与所选项目模式不一致",
        });
        return;
      }

      const resolvedMode: WorkoutMode =
        data.quickExercise?.mode ??
        data.mode ??
        (data.durationMinutes !== undefined &&
        data.durationMinutes !== null &&
        (!data.sets || data.sets.length === 0)
          ? "duration"
          : "sets");

      if (resolvedMode === "sets") {
        if (!data.sets || data.sets.length < 1) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["sets"],
            message: "请至少记录 1 组",
          });
        }
        if (data.durationMinutes !== undefined && data.durationMinutes !== null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["durationMinutes"],
            message: "力量逐组记录不支持填写时长分钟数",
          });
        }
        if (data.intensity !== undefined && data.intensity !== null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["intensity"],
            message: "力量逐组记录不支持填写体感强度",
          });
        }
      } else {
        if (data.durationMinutes === undefined || data.durationMinutes === null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["durationMinutes"],
            message: "按时长训练必须填写训练分钟数",
          });
        }
        if (data.sets && data.sets.length > 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["sets"],
            message: "按时长训练不支持填写逐组重量与次数",
          });
        }
      }
    })
    .transform((data): WorkoutLogCreatePayload => {
      const mode: WorkoutMode =
        data.quickExercise?.mode ??
        data.mode ??
        (data.durationMinutes !== undefined &&
        data.durationMinutes !== null &&
        (!data.sets || data.sets.length === 0)
          ? "duration"
          : "sets");
      return {
        ...(data.exerciseId ? { exerciseId: data.exerciseId } : {}),
        ...(data.quickExercise ? { quickExercise: data.quickExercise } : {}),
        date: data.date,
        mode,
        sets: mode === "sets" ? (data.sets ?? []) : [],
        durationMinutes: mode === "duration" ? (data.durationMinutes ?? null) : null,
        intensity: mode === "duration" ? (data.intensity ?? null) : null,
        caloriesKcal: data.caloriesKcal ?? null,
        note: data.note,
      };
    });

  const create = z
    .object({
      requestId: z.string().uuid("提交编号不合法"),
      log: createPayload,
    })
    .strict();

  const updatePayload = z
    .object({
      mode: workoutModeSchema.optional(),
      sets: z.array(workoutSetSchema).max(WORKOUT_MAX_SETS, `单次动作最多记录 ${WORKOUT_MAX_SETS} 组`).optional(),
      durationMinutes: workoutDurationMinutesSchema.nullable().optional(),
      intensity: workoutIntensitySchema.nullable().optional(),
      caloriesKcal: workoutCaloriesSchema.nullable().optional(),
      note: optionalNote(300, "备注"),
    })
    .strict()
    .superRefine((data, ctx) => {
      const resolvedMode: WorkoutMode =
        data.mode ??
        (data.durationMinutes !== undefined &&
        data.durationMinutes !== null &&
        (!data.sets || data.sets.length === 0)
          ? "duration"
          : "sets");

      if (resolvedMode === "sets") {
        if (!data.sets || data.sets.length < 1) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["sets"],
            message: "请至少记录 1 组",
          });
        }
        if (data.durationMinutes !== undefined && data.durationMinutes !== null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["durationMinutes"],
            message: "力量逐组记录不支持填写时长分钟数",
          });
        }
        if (data.intensity !== undefined && data.intensity !== null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["intensity"],
            message: "力量逐组记录不支持填写体感强度",
          });
        }
      } else {
        if (data.durationMinutes === undefined || data.durationMinutes === null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["durationMinutes"],
            message: "按时长训练必须填写训练分钟数",
          });
        }
        if (data.sets && data.sets.length > 0) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["sets"],
            message: "按时长训练不支持填写逐组重量与次数",
          });
        }
      }
    })
    .transform((data): WorkoutLogUpdatePayload => {
      const mode: WorkoutMode =
        data.mode ??
        (data.durationMinutes !== undefined &&
        data.durationMinutes !== null &&
        (!data.sets || data.sets.length === 0)
          ? "duration"
          : "sets");
      return {
        mode,
        sets: mode === "sets" ? (data.sets ?? []) : [],
        durationMinutes: mode === "duration" ? (data.durationMinutes ?? null) : null,
        intensity: mode === "duration" ? (data.intensity ?? null) : null,
        caloriesKcal: data.caloriesKcal,
        note: data.note,
      };
    });

  const update = z
    .object({
      version: z.number().int().min(1),
      log: updatePayload,
    })
    .strict();

  const remove = z
    .object({
      version: z.number().int().min(1),
    })
    .strict();

  return {
    create,
    createPayload,
    update,
    updatePayload,
    remove,
  };
}

export type WorkoutExerciseCreateInput = z.infer<typeof workoutExerciseCreateSchema>;
export type WorkoutExercisePatchInput = z.infer<typeof workoutExercisePatchSchema>;
