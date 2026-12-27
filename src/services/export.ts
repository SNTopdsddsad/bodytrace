/**
 * Pro 专属手账数据导出服务：
 * 1. 按当前商店环境（Production / Sandbox）实时核验本人 `allowDataExport` 权益；
 * 2. 在单个只读事务内按业务日区间读取本人四大核心记录（饮食明细、身体指标、补剂打卡、力量训练），保证 MVCC 一致性快照；
 * 3. 严格排除软删除行、餐照 COS 签名链接、内部营养基准及 Apple HealthKit 能量同步表。
 */
import { and, eq, getTableColumns, gte, isNull, lte } from "drizzle-orm";
import { db } from "@/db";
import {
  dailyGoal,
  mealEntry,
  measurement,
  supplementIntake,
  workoutExercise,
  workoutLog,
} from "@/db/schema";
import { todayStr } from "@/lib/date";
import {
  exportQuerySchemas,
  resolveExportDateWindow,
  type ExportMealEntry,
  type ExportQueryInput,
  type ExportWorkoutLog,
  type JournalExportPayload,
} from "@/lib/export";
import type { Measurement } from "@/lib/measurements";
import { MEAL_ORDER, round1, type MealType } from "@/lib/nutrition";
import { SUPPLEMENT_SLOTS, roundQty, type SupplementIntake, type SupplementSlot } from "@/lib/supplements";
import { round2, type WorkoutSet } from "@/lib/workouts";
import {
  EntitlementError,
  getEntitlementSnapshotForUser,
  type StoreEnvironment,
} from "./entitlement";
import { DEFAULT_GOALS } from "./goals";

const mealColumns = (() => {
  const cols = { ...getTableColumns(mealEntry) };
  delete (cols as { nutritionBasis?: unknown }).nutritionBasis;
  return cols as Omit<ReturnType<typeof getTableColumns<typeof mealEntry>>, "nutritionBasis">;
})();

const MEAL_RANK: Record<MealType, number> = Object.fromEntries(
  MEAL_ORDER.map((type, idx) => [type, idx]),
) as Record<MealType, number>;

const SLOT_RANK: Record<SupplementSlot, number> = Object.fromEntries(
  SUPPLEMENT_SLOTS.map((slot, idx) => [slot, idx]),
) as Record<SupplementSlot, number>;

function asDate(raw: Date | string | number): Date {
  if (raw instanceof Date) return raw;
  const text = String(raw);
  return new Date(text.includes("T") ? text : `${text.replace(" ", "T")}Z`);
}

function formatMeasurementDecimal(raw: string | number | null): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") return raw.toFixed(2);
  const trimmed = raw.trim();
  const parsed = Number(trimmed);
  return Number.isFinite(parsed) ? parsed.toFixed(2) : trimmed;
}

function normalizeWorkoutSets(raw: unknown): WorkoutSet[] {
  const parsed =
    typeof raw === "string"
      ? (() => {
          try {
            return JSON.parse(raw) as unknown;
          } catch {
            return [];
          }
        })()
      : raw;
  if (!Array.isArray(parsed)) return [];
  return parsed
    .filter(
      (item): item is { weightKg: number; reps: number } =>
        Boolean(item) &&
        typeof (item as { weightKg?: unknown }).weightKg === "number" &&
        typeof (item as { reps?: unknown }).reps === "number",
    )
    .map((item) => ({
      weightKg: round2(item.weightKg),
      reps: Math.trunc(item.reps),
    }));
}

export class ExportValidationError extends Error {}

export async function getJournalExportData(
  userId: string,
  input: ExportQueryInput,
  environment: StoreEnvironment,
): Promise<JournalExportPayload> {
  const today = todayStr();
  const validated = exportQuerySchemas(today).query.safeParse(input);
  if (!validated.success) {
    const first = validated.error.issues[0];
    throw new ExportValidationError(
      first ? `${first.path.join(".") ? `${first.path.join(".")}: ` : ""}${first.message}` : "导出参数不合法",
    );
  }

  const snapshot = await getEntitlementSnapshotForUser(userId, environment);
  if (!snapshot.limits.allowDataExport) {
    throw new EntitlementError("当前账号未开通数据导出权益", "PRO_EXPORT_REQUIRED", 403);
  }

  const { scope, date } = validated.data;
  const { from, to } = resolveExportDateWindow(scope, today, date);
  const timeZone =
    (typeof process !== "undefined" ? process.env?.APP_TIMEZONE : undefined) ?? "Asia/Shanghai";

  // 显式指定可重复读，防止其他设备在分表查询之间写入，使同一份导出混入不同时点的数据。
  return db.transaction(async (tx) => {
    const [goalRow] = await tx
      .select()
      .from(dailyGoal)
      .where(eq(dailyGoal.userId, userId))
      .limit(1);

    const goals = goalRow
      ? {
          calories: goalRow.calories,
          protein: goalRow.protein,
          carbs: goalRow.carbs,
          fat: goalRow.fat,
        }
      : { ...DEFAULT_GOALS };

    const mealRows = await tx
      .select(mealColumns)
      .from(mealEntry)
      .where(
        and(
          eq(mealEntry.userId, userId),
          from ? gte(mealEntry.date, from) : undefined,
          lte(mealEntry.date, to),
        ),
      );

    const measurementRows = await tx
      .select()
      .from(measurement)
      .where(
        and(
          eq(measurement.userId, userId),
          isNull(measurement.deletedAt),
          from ? gte(measurement.date, from) : undefined,
          lte(measurement.date, to),
        ),
      );

    const supplementRows = await tx
      .select()
      .from(supplementIntake)
      .where(
        and(
          eq(supplementIntake.userId, userId),
          isNull(supplementIntake.deletedAt),
          from ? gte(supplementIntake.date, from) : undefined,
          lte(supplementIntake.date, to),
        ),
      );

    const exerciseRows = await tx
      .select({
        id: workoutExercise.id,
        name: workoutExercise.name,
        status: workoutExercise.status,
      })
      .from(workoutExercise)
      .where(eq(workoutExercise.userId, userId));

    const workoutRows = await tx
      .select()
      .from(workoutLog)
      .where(
        and(
          eq(workoutLog.userId, userId),
          isNull(workoutLog.deletedAt),
          from ? gte(workoutLog.date, from) : undefined,
          lte(workoutLog.date, to),
        ),
      );

    const meals: ExportMealEntry[] = [...mealRows]
      .sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        const mealDiff = (MEAL_RANK[a.mealType] ?? 99) - (MEAL_RANK[b.mealType] ?? 99);
        if (mealDiff !== 0) return mealDiff;
        const timeDiff = asDate(a.createdAt).getTime() - asDate(b.createdAt).getTime();
        if (timeDiff !== 0) return timeDiff;
        return a.id.localeCompare(b.id);
      })
      .map((row) => ({
        id: row.id,
        userId: row.userId,
        date: row.date,
        mealType: row.mealType,
        mealTime: row.mealTime ?? null,
        foodId: row.foodId ?? null,
        referenceCode: row.referenceCode ?? null,
        name: row.name,
        grams: round1(Number(row.grams)),
        calories: round1(Number(row.calories)),
        protein: round1(Number(row.protein)),
        carbs: round1(Number(row.carbs)),
        fat: round1(Number(row.fat)),
        createdAt: asDate(row.createdAt).toISOString(),
      }));

    const measurements: Measurement[] = [...measurementRows]
      .sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        if (a.time !== b.time) {
          if (a.time && b.time) return b.time.localeCompare(a.time);
          return a.time ? -1 : 1;
        }
        const createdDiff = asDate(b.createdAt).getTime() - asDate(a.createdAt).getTime();
        if (createdDiff !== 0) return createdDiff;
        return b.id.localeCompare(a.id);
      })
      .map((row) => ({
        id: row.id,
        kind: row.kind,
        date: row.date,
        time: row.time ?? null,
        timeZone: row.timeZone,
        value: row.kind === "bloodPressure" ? null : formatMeasurementDecimal(row.value),
        systolic: row.kind === "bloodPressure" ? row.systolic : null,
        diastolic: row.kind === "bloodPressure" ? row.diastolic : null,
        period: row.kind === "bloodPressure" ? (row.period ?? null) : null,
        note: row.note ?? null,
        version: Number(row.version),
        createdAt: asDate(row.createdAt).toISOString(),
        updatedAt: asDate(row.updatedAt).toISOString(),
      }));

    const supplementIntakes: SupplementIntake[] = [...supplementRows]
      .sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        const slotDiff = (SLOT_RANK[a.slot] ?? 99) - (SLOT_RANK[b.slot] ?? 99);
        if (slotDiff !== 0) return slotDiff;
        if ((a.takenTime ?? null) !== (b.takenTime ?? null)) {
          if (a.takenTime && b.takenTime) return a.takenTime.localeCompare(b.takenTime);
          return a.takenTime ? -1 : 1;
        }
        const createdDiff = asDate(a.createdAt).getTime() - asDate(b.createdAt).getTime();
        if (createdDiff !== 0) return createdDiff;
        return a.id.localeCompare(b.id);
      })
      .map((row) => ({
        id: row.id,
        supplementId: row.supplementId ?? null,
        date: row.date,
        slot: row.slot,
        takenTime: row.takenTime ?? null,
        timeZone: row.timeZone,
        name: row.name,
        quantity: roundQty(Number(row.quantity)),
        unit: row.unit,
        spec: row.spec ?? null,
        note: row.note ?? null,
        isAdhoc: Boolean(row.isAdhoc),
        version: Number(row.version),
        createdAt: asDate(row.createdAt).toISOString(),
        updatedAt: asDate(row.updatedAt).toISOString(),
      }));

    const exerciseMap = new Map(
      exerciseRows.map((item) => [item.id, { name: item.name, archived: item.status === "archived" }]),
    );

    const workoutLogs: ExportWorkoutLog[] = [...workoutRows]
      .sort((a, b) => {
        if (a.date !== b.date) return b.date.localeCompare(a.date);
        const createdDiff = asDate(a.createdAt).getTime() - asDate(b.createdAt).getTime();
        if (createdDiff !== 0) return createdDiff;
        return a.id.localeCompare(b.id);
      })
      .map((row) => {
        const linked = row.exerciseId ? exerciseMap.get(row.exerciseId) : undefined;
        return {
          id: row.id,
          exerciseId: row.exerciseId ?? null,
          exerciseName: linked ? linked.name : row.exerciseName,
          exerciseArchived: linked ? linked.archived : false,
          date: row.date,
          timeZone: row.timeZone,
          mode: row.mode,
          sets: normalizeWorkoutSets(row.sets),
          setCount: Number(row.setCount),
          totalReps: Number(row.totalReps),
          maxWeightKg: round2(Number(row.maxWeightKg)),
          totalVolumeKg: round2(Number(row.totalVolumeKg)),
          durationMinutes: row.durationMinutes !== null && row.durationMinutes !== undefined ? Number(row.durationMinutes) : null,
          intensity: row.intensity ?? null,
          caloriesKcal: row.caloriesKcal !== null && row.caloriesKcal !== undefined ? Number(row.caloriesKcal) : null,
          note: row.note ?? null,
          version: Number(row.version),
          createdAt: asDate(row.createdAt).toISOString(),
          updatedAt: asDate(row.updatedAt).toISOString(),
        };
      });

    return {
      storeEnvironment: snapshot.storeEnvironment,
      today,
      timeZone,
      scope,
      from,
      to,
      goals,
      meals,
      measurements,
      supplementIntakes,
      workoutLogs,
    };
  }, {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
}
