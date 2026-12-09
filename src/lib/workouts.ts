import { z } from "zod";
import { isValidDateStr, shiftDate } from "./date";

export const WORKOUT_EXERCISE_STATUSES = ["active", "archived"] as const;
export type WorkoutExerciseStatus = (typeof WORKOUT_EXERCISE_STATUSES)[number];

export const WORKOUT_MAX_SETS = 30;
export const WORKOUT_MIN_WEIGHT_KG = 0;
export const WORKOUT_MAX_WEIGHT_KG = 1000;
export const WORKOUT_MAX_REPS = 200;

export type WorkoutSet = {
  weightKg: number;
  reps: number;
};

export type WorkoutExercise = {
  id: string;
  name: string;
  note: string | null;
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
};

export type WorkoutLogEntry = {
  id: string;
  exerciseId: string | null;
  exerciseName: string;
  exerciseArchived: boolean;
  date: string;
  timeZone: string;
  sets: WorkoutSet[];
  setCount: number;
  totalReps: number;
  maxWeightKg: number;
  totalVolumeKg: number;
  note: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  comparison: WorkoutComparison;
};

export type WorkoutPreviousHint = {
  logId: string;
  date: string;
  sets: WorkoutSet[];
  setCount: number;
  totalReps: number;
  maxWeightKg: number;
  totalVolumeKg: number;
};

export type WorkoutRecentDay = {
  date: string;
  exerciseCount: number;
  totalSets: number;
  totalVolumeKg: number;
};

export type WorkoutWeekSummary = {
  weekStart: string;
  weekEnd: string;
  trainingDays: number;
  exerciseCheckins: number;
  totalSets: number;
  totalVolumeKg: number;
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

export type WorkoutExerciseDetail = {
  exercise: WorkoutExercise;
  summary: {
    totalSessions: number;
    totalSets: number;
    bestVolume: WorkoutBestRecord | null;
    bestMaxWeight: WorkoutBestRecord | null;
    latestComparison: WorkoutComparison | null;
  };
  /** 按业务日期倒序排列，最新一次在前。 */
  history: WorkoutLogEntry[];
};

export type WorkoutExerciseTemplate = {
  name: string;
  note: string | null;
};

export const WORKOUT_EXERCISE_TEMPLATES: WorkoutExerciseTemplate[] = [
  { name: "杠铃平板卧推", note: "杠铃总重" },
  { name: "哑铃上斜卧推", note: "单只哑铃" },
  { name: "坐姿推胸机", note: "固定器械" },
  { name: "高位下拉", note: "固定器械" },
  { name: "坐姿划船", note: "固定器械" },
  { name: "杠铃划船", note: "杠铃总重" },
  { name: "杠铃深蹲", note: "杠铃总重" },
  { name: "倒蹬机", note: "固定器械" },
  { name: "罗马尼亚硬拉", note: "杠铃总重" },
  { name: "坐姿哑铃推举", note: "单只哑铃" },
  { name: "哑铃侧平举", note: "单只哑铃" },
  { name: "哑铃弯举", note: "单只哑铃" },
];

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
  };
}

type ComparableLog = {
  id: string;
  date: string;
  createdAt: string | Date;
  totalVolumeKg: number;
  maxWeightKg: number;
  totalReps: number;
  setCount: number;
};

export type WorkoutComparisonBaseline = {
  previous: Pick<ComparableLog, "date" | "totalVolumeKg" | "maxWeightKg" | "totalReps" | "setCount">;
  bestVolumeKg: number;
  bestMaxWeightKg: number;
};

function sortKeyTime(value: string | Date): number {
  return value instanceof Date ? value.getTime() : Date.parse(value);
}

/**
 * 计算同一动作全部有效记录的“较上次对比”与“历史新高”。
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

  for (const curr of ordered) {
    const currVol = round2(curr.totalVolumeKg);
    const currMax = round2(curr.maxWeightKg);

    if (!prev) {
      result.set(curr.id, emptyComparison());
      bestVolumeSoFar = currVol;
      bestMaxWeightSoFar = currMax;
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
    });
    prev = curr;
  }

  return result;
}

export function buildWeekSummary(
  weekStart: string,
  weekEnd: string,
  entries: Pick<WorkoutLogEntry, "date" | "setCount" | "totalVolumeKg" | "comparison">[],
): WorkoutWeekSummary {
  const days = new Set<string>();
  let totalSets = 0;
  let totalVolumeKg = 0;
  let prCount = 0;
  for (const entry of entries) {
    days.add(entry.date);
    totalSets += entry.setCount;
    totalVolumeKg += entry.totalVolumeKg;
    if (entry.comparison.isVolumePr || entry.comparison.isMaxWeightPr) {
      prCount += 1;
    }
  }
  return {
    weekStart,
    weekEnd,
    trainingDays: days.size,
    exerciseCheckins: entries.length,
    totalSets,
    totalVolumeKg: round2(totalVolumeKg),
    prCount,
  };
}

export function summarizeWorkoutDays(
  dates: string[],
  logs: Pick<WorkoutLogEntry, "date" | "setCount" | "totalVolumeKg">[],
): WorkoutRecentDay[] {
  const map = new Map<string, { exerciseCount: number; totalSets: number; totalVolumeKg: number }>();
  for (const log of logs) {
    const current = map.get(log.date) ?? { exerciseCount: 0, totalSets: 0, totalVolumeKg: 0 };
    current.exerciseCount += 1;
    current.totalSets += log.setCount;
    current.totalVolumeKg = round2(current.totalVolumeKg + log.totalVolumeKg);
    map.set(log.date, current);
  }
  return dates.map((date) => {
    const agg = map.get(date);
    return {
      date,
      exerciseCount: agg?.exerciseCount ?? 0,
      totalSets: agg?.totalSets ?? 0,
      totalVolumeKg: agg?.totalVolumeKg ?? 0,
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

export const workoutExerciseCreateSchema = z
  .object({
    requestId: z.string().uuid("提交编号不合法").optional(),
    name: z.string().trim().min(1, "请填写动作名称").max(100, "动作名称最多 100 字"),
    note: optionalNote(255, "备注"),
  })
  .strict();

export const workoutExercisePatchSchema = z
  .object({
    name: z.string().trim().min(1, "请填写动作名称").max(100, "动作名称最多 100 字").optional(),
    note: optionalNote(255, "备注").optional(),
    status: z.enum(WORKOUT_EXERCISE_STATUSES, { message: "动作状态不合法" }).optional(),
    sortOrder: z.number().int("排序值必须为整数").min(0).max(10000).optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0, "至少修改一项内容");

export const workoutExerciseReorderSchema = z
  .object({
    exerciseIds: z
      .array(z.string().uuid("动作编号不合法"))
      .min(1, "请提供至少一个动作编号")
      .max(200, "动作数量超出限制")
      .refine((ids) => new Set(ids).size === ids.length, "排序列表中存在重复动作"),
  })
  .strict();

export function workoutLogSchemas(today: string) {
  const dateField = z
    .string()
    .refine(isValidDateStr, "请填写有效日期 YYYY-MM-DD")
    .refine((value) => value <= today, "不能记录未来日期");

  const createPayload = z
    .object({
      exerciseId: z.string().uuid("动作编号不合法"),
      date: dateField,
      sets: workoutSetsSchema,
      note: optionalNote(300, "备注"),
    })
    .strict();

  const create = z
    .object({
      requestId: z.string().uuid("提交编号不合法"),
      log: createPayload,
    })
    .strict();

  const updatePayload = z
    .object({
      sets: workoutSetsSchema,
      note: optionalNote(300, "备注"),
    })
    .strict();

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
export type WorkoutLogCreatePayload = z.infer<ReturnType<typeof workoutLogSchemas>["createPayload"]>;
export type WorkoutLogUpdatePayload = z.infer<ReturnType<typeof workoutLogSchemas>["updatePayload"]>;
