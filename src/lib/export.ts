import { z } from "zod";
import { isValidDateStr, shiftDate } from "./date";
import type { MealType } from "./nutrition";
import type { Measurement } from "./measurements";
import type { SupplementIntake } from "./supplements";
import type { WorkoutIntensity, WorkoutMode, WorkoutSet } from "./workouts";
import type { appleStoreEnvironments } from "@/db/schema";

export type ExportStoreEnvironment = (typeof appleStoreEnvironments)[number];

export const EXPORT_SCOPES = ["all", "90d", "30d", "day"] as const;
export type ExportScope = (typeof EXPORT_SCOPES)[number];

export type ExportQueryInput = {
  scope: ExportScope;
  date?: string;
};

export function exportQuerySchemas(today: string) {
  const validDate = z
    .string()
    .refine((value) => isValidDateStr(value), { message: "日期格式不合法，应为真实 YYYY-MM-DD" })
    .refine((value) => value <= today, { message: "不能导出未来日期的记录" });

  const query = z
    .object({
      scope: z.enum(EXPORT_SCOPES).default("30d"),
      date: validDate.optional(),
    })
    .strict()
    .refine((data) => data.scope === "day" || data.date === undefined, {
      message: "仅单日导出（scope=day）可指定 date 参数",
      path: ["date"],
    });

  return { validDate, query };
}

/**
 * 严格解析 URLSearchParams，拒绝未知参数或同名重复参数，防止客户端拼写错误被静默回退。
 */
export function parseExportSearchParams(searchParams: URLSearchParams, today: string) {
  const raw: Record<string, unknown> = {};
  for (const key of new Set(searchParams.keys())) {
    const values = searchParams.getAll(key);
    raw[key] = values.length > 1 ? values : values[0];
  }
  return exportQuerySchemas(today).query.safeParse(raw);
}

/**
 * 根据导出范围与当前业务日（Asia/Shanghai）解析闭区间 [from, to]。
 * `all` 模式下 `from` 为 `null`，`to` 恒为当前业务日 `today`。
 */
export function resolveExportDateWindow(
  scope: ExportScope,
  today: string,
  date?: string,
): { from: string | null; to: string } {
  switch (scope) {
    case "day": {
      const target = date ?? today;
      return { from: target, to: target };
    }
    case "30d":
      return { from: shiftDate(today, -29), to: today };
    case "90d":
      return { from: shiftDate(today, -89), to: today };
    case "all":
      return { from: null, to: today };
  }
}

export type ExportMealEntry = {
  id: string;
  userId: string;
  date: string;
  mealType: MealType;
  mealTime: string | null;
  foodId: string | null;
  referenceCode: string | null;
  name: string;
  grams: number;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
  createdAt: string;
};

export type ExportWorkoutLog = {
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
};

export type JournalExportPayload = {
  storeEnvironment: ExportStoreEnvironment;
  today: string;
  timeZone: string;
  scope: ExportScope;
  from: string | null;
  to: string;
  goals: {
    calories: number;
    protein: number;
    carbs: number;
    fat: number;
  };
  meals: ExportMealEntry[];
  measurements: Measurement[];
  supplementIntakes: SupplementIntake[];
  workoutLogs: ExportWorkoutLog[];
};
