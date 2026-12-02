import { createHash, randomUUID } from "node:crypto";
import { and, asc, between, desc, eq, gte, inArray, isNull, lt, lte, max, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import { db } from "@/db";
import {
  user,
  workoutExercise,
  workoutExerciseCreateRequest,
  workoutLog,
} from "@/db/schema";
import type { WorkoutExerciseRow, WorkoutLogRow } from "@/db/schema";
import { shiftDate, todayStr } from "@/lib/date";
import {
  buildWeekSummary,
  computeExerciseComparisons,
  computeWorkoutMetrics,
  emptyComparison,
  getWeekRange,
  round2,
  summarizeWorkoutDays,
  type WorkoutBestRecord,
  type WorkoutComparison,
  type WorkoutComparisonBaseline,
  type WorkoutDashboard,
  type WorkoutExercise,
  type WorkoutExerciseCreateInput,
  type WorkoutExerciseDetail,
  type WorkoutExercisePatchInput,
  type WorkoutLogCreatePayload,
  type WorkoutLogEntry,
  type WorkoutLogUpdatePayload,
  type WorkoutPreviousHint,
  type WorkoutRecentDay,
  type WorkoutSet,
} from "@/lib/workouts";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type WorkoutReader = Pick<typeof db, "select">;

// 与清空记录、补剂使用同一锁序：先锁用户行，串行化同账号的建库/打卡唯一性与排序写入。
async function lockWorkoutOwner(tx: Tx, userId: string) {
  await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
}

export class WorkoutConflict extends Error {}
export class WorkoutNotFound extends Error {}

const ownedActiveLog = (userId: string) =>
  and(eq(workoutLog.userId, userId), isNull(workoutLog.deletedAt));

function normalizeSets(raw: unknown): WorkoutSet[] {
  if (!Array.isArray(raw)) return [];
  return raw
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

function setsEqual(a: WorkoutSet[], b: WorkoutSet[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (round2(a[i].weightKg) !== round2(b[i].weightKg) || a[i].reps !== b[i].reps) {
      return false;
    }
  }
  return true;
}

function exerciseDto(row: WorkoutExerciseRow): WorkoutExercise {
  return {
    id: row.id,
    name: row.name,
    note: row.note ?? null,
    status: row.status,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function logDto(
  row: WorkoutLogRow,
  exerciseMap: Map<string, WorkoutExercise>,
  comparison: WorkoutComparison,
): WorkoutLogEntry {
  const linked = row.exerciseId ? exerciseMap.get(row.exerciseId) : undefined;
  return {
    id: row.id,
    exerciseId: row.exerciseId ?? null,
    exerciseName: linked ? linked.name : row.exerciseName,
    exerciseArchived: linked ? linked.status === "archived" : false,
    date: row.date,
    timeZone: row.timeZone,
    sets: normalizeSets(row.sets),
    setCount: row.setCount,
    totalReps: row.totalReps,
    maxWeightKg: round2(Number(row.maxWeightKg)),
    totalVolumeKg: round2(Number(row.totalVolumeKg)),
    note: row.note ?? null,
    version: row.version,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    comparison,
  };
}

function buildComparisonsForRows(
  rows: WorkoutLogRow[],
  baselines = new Map<string, WorkoutComparisonBaseline>(),
): Map<string, WorkoutComparison> {
  const grouped = new Map<string, WorkoutLogRow[]>();
  const result = new Map<string, WorkoutComparison>();

  for (const row of rows) {
    if (!row.seriesId) {
      result.set(row.id, emptyComparison());
      continue;
    }
    const list = grouped.get(row.seriesId);
    if (list) {
      list.push(row);
    } else {
      grouped.set(row.seriesId, [row]);
    }
  }

  for (const [seriesId, list] of grouped) {
    const map = computeExerciseComparisons(
      list.map((item) => ({
        id: item.id,
        date: item.date,
        createdAt: item.createdAt,
        totalVolumeKg: round2(Number(item.totalVolumeKg)),
        maxWeightKg: round2(Number(item.maxWeightKg)),
        totalReps: item.totalReps,
        setCount: item.setCount,
      })),
      baselines.get(seriesId),
    );
    for (const [id, cmp] of map) {
      result.set(id, cmp);
    }
  }

  return result;
}

/** 只读取窗口内动作的历史峰值和窗口前最后一次的对比指标。 */
async function comparisonsForWindow(
  reader: WorkoutReader,
  userId: string,
  start: string,
  rows: WorkoutLogRow[],
) {
  const ids = [...new Set(rows.flatMap((row) => row.seriesId ? [row.seriesId] : []))];
  if (!ids.length) return buildComparisonsForRows(rows);

  const prior = reader.select({
    seriesId: workoutLog.seriesId,
    lastDate: max(workoutLog.date).as("last_date"),
    bestVolume: max(workoutLog.totalVolumeKg).as("best_volume"),
    bestWeight: max(workoutLog.maxWeightKg).as("best_weight"),
  })
    .from(workoutLog)
    .where(and(ownedActiveLog(userId), inArray(workoutLog.seriesId, ids), lt(workoutLog.date, start)))
    .groupBy(workoutLog.seriesId)
    .as("prior");
  const previousRows = await reader.select({
    seriesId: workoutLog.seriesId,
    date: workoutLog.date,
    totalVolumeKg: workoutLog.totalVolumeKg,
    maxWeightKg: workoutLog.maxWeightKg,
    totalReps: workoutLog.totalReps,
    setCount: workoutLog.setCount,
    bestVolume: prior.bestVolume,
    bestWeight: prior.bestWeight,
  }).from(prior).innerJoin(workoutLog, and(
    ownedActiveLog(userId),
    eq(workoutLog.seriesId, prior.seriesId),
    eq(workoutLog.date, prior.lastDate),
  ));
  const baselines = new Map<string, WorkoutComparisonBaseline>();
  for (const item of previousRows) {
    if (!item.seriesId) continue;
    baselines.set(item.seriesId, {
      previous: {
        date: item.date,
        totalVolumeKg: Number(item.totalVolumeKg),
        maxWeightKg: Number(item.maxWeightKg),
        totalReps: item.totalReps,
        setCount: item.setCount,
      },
      bestVolumeKg: Number(item.bestVolume),
      bestMaxWeightKg: Number(item.bestWeight),
    });
  }
  return buildComparisonsForRows(rows, baselines);
}

async function computeComparisonInTx(tx: Tx, userId: string, row: WorkoutLogRow) {
  const comparisons = await comparisonsForWindow(tx, userId, row.date, [row]);
  return comparisons.get(row.id) ?? emptyComparison();
}

function logCreateHash(input: WorkoutLogCreatePayload): string {
  const sets = input.sets.map(({ weightKg, reps }) => [weightKg, reps]);
  const payload = [input.exerciseId, input.date, sets, input.note ?? null];
  return createHash("sha256").update(JSON.stringify(payload)).digest("hex");
}

function originalLogHash(row: WorkoutLogRow): string | null {
  if (row.createPayloadHash) return row.createPayloadHash;
  // 0015 旧记录仅在首次编辑前仍有完整的创建载荷。
  if (row.version !== 1 || !row.seriesId) return null;
  return logCreateHash({
    exerciseId: row.seriesId, date: row.date, sets: normalizeSets(row.sets), note: row.note,
  });
}

function matchesLogUpdateInput(row: WorkoutLogRow, input: WorkoutLogUpdatePayload): boolean {
  return (
    (row.note ?? null) === (input.note ?? null) &&
    setsEqual(normalizeSets(row.sets), input.sets)
  );
}

/* ───────────────────────────── 个人动作清单 ───────────────────────────── */

export async function listWorkoutExercises(userId: string, reader: WorkoutReader = db): Promise<WorkoutExercise[]> {
  const rows = await reader
    .select()
    .from(workoutExercise)
    .where(eq(workoutExercise.userId, userId))
    .orderBy(
      asc(workoutExercise.status),
      asc(workoutExercise.sortOrder),
      asc(workoutExercise.createdAt),
      asc(workoutExercise.id),
    );
  return rows.map(exerciseDto);
}

export async function createWorkoutExercise(
  userId: string,
  input: WorkoutExerciseCreateInput,
): Promise<{ exercise: WorkoutExercise; created: boolean }> {
  const { requestId, ...values } = input;
  const payloadHash = createHash("sha256").update(JSON.stringify(values)).digest("hex");
  const id = randomUUID();

  return db.transaction(async (tx) => {
    await lockWorkoutOwner(tx, userId);

    if (requestId) {
      const [prior] = await tx
        .select()
        .from(workoutExerciseCreateRequest)
        .where(
          and(
            eq(workoutExerciseCreateRequest.userId, userId),
            eq(workoutExerciseCreateRequest.requestId, requestId),
          ),
        );
      if (prior) {
        if (prior.payloadHash !== payloadHash) {
          throw new WorkoutConflict("本次提交编号已用于其他动作");
        }
        if (!prior.exerciseId) {
          throw new WorkoutConflict("这个动作已删除");
        }
        const [row] = await tx
          .select()
          .from(workoutExercise)
          .where(and(eq(workoutExercise.userId, userId), eq(workoutExercise.id, prior.exerciseId)));
        if (!row) {
          throw new WorkoutConflict("这个动作已删除");
        }
        return { exercise: exerciseDto(row), created: false };
      }
    }

    const [maxOrderRow] = await tx
      .select({ maxOrder: sql<number | null>`MAX(${workoutExercise.sortOrder})` })
      .from(workoutExercise)
      .where(eq(workoutExercise.userId, userId));
    const nextSortOrder =
      maxOrderRow && maxOrderRow.maxOrder !== null ? Number(maxOrderRow.maxOrder) + 1 : 0;

    await tx.insert(workoutExercise).values({
      id,
      userId,
      name: input.name,
      note: input.note,
      status: "active",
      sortOrder: nextSortOrder,
    });

    if (requestId) {
      await tx.insert(workoutExerciseCreateRequest).values({
        userId,
        requestId,
        payloadHash,
        exerciseId: id,
      });
    }

    const [row] = await tx
      .select()
      .from(workoutExercise)
      .where(and(eq(workoutExercise.id, id), eq(workoutExercise.userId, userId)));
    return { exercise: exerciseDto(row), created: true };
  });
}

export async function updateWorkoutExercise(
  userId: string,
  id: string,
  patch: WorkoutExercisePatchInput,
): Promise<WorkoutExercise | null> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select()
      .from(workoutExercise)
      .where(and(eq(workoutExercise.id, id), eq(workoutExercise.userId, userId)))
      .for("update");
    if (!existing) return null;

    await tx
      .update(workoutExercise)
      .set({
        name: patch.name ?? existing.name,
        note: patch.note !== undefined ? patch.note : existing.note,
        status: patch.status ?? existing.status,
        sortOrder: patch.sortOrder ?? existing.sortOrder,
        updatedAt: new Date(),
      })
      .where(and(eq(workoutExercise.id, id), eq(workoutExercise.userId, userId)));

    const [updated] = await tx
      .select()
      .from(workoutExercise)
      .where(and(eq(workoutExercise.id, id), eq(workoutExercise.userId, userId)));
    return exerciseDto(updated);
  });
}

export async function reorderWorkoutExercises(
  userId: string,
  exerciseIds: string[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await lockWorkoutOwner(tx, userId);
    const owned = await tx
      .select({ id: workoutExercise.id })
      .from(workoutExercise)
      .where(eq(workoutExercise.userId, userId))
      .orderBy(
        asc(workoutExercise.status),
        asc(workoutExercise.sortOrder),
        asc(workoutExercise.createdAt),
        asc(workoutExercise.id),
      );
    const ownedSet = new Set(owned.map((row) => row.id));
    for (const id of exerciseIds) {
      if (!ownedSet.has(id)) {
        throw new WorkoutNotFound("动作不存在");
      }
    }

    const explicitSet = new Set(exerciseIds);
    const remaining = owned.map((row) => row.id).filter((id) => !explicitSet.has(id));
    const orderedIds = [...exerciseIds, ...remaining];
    const now = new Date();

    for (let index = 0; index < orderedIds.length; index += 1) {
      await tx
        .update(workoutExercise)
        .set({ sortOrder: index, updatedAt: now })
        .where(and(eq(workoutExercise.userId, userId), eq(workoutExercise.id, orderedIds[index])));
    }
  });
}

export async function deleteWorkoutExercise(userId: string, id: string): Promise<boolean> {
  return db.transaction(async (tx) => {
    await lockWorkoutOwner(tx, userId);
    const [result] = await tx.delete(workoutExercise)
      .where(and(eq(workoutExercise.id, id), eq(workoutExercise.userId, userId)));
    return result.affectedRows > 0;
  });
}

/* ───────────────────────────── 按动作打卡记录 ───────────────────────────── */

export async function createWorkoutLog(
  userId: string,
  requestId: string,
  input: WorkoutLogCreatePayload,
): Promise<{ entry: WorkoutLogEntry; created: boolean }> {
  return db.transaction(async (tx) => {
    await lockWorkoutOwner(tx, userId);

    const [existingByReq] = await tx
      .select()
      .from(workoutLog)
      .where(and(eq(workoutLog.userId, userId), eq(workoutLog.requestId, requestId)));

    if (existingByReq) {
      if (existingByReq.deletedAt) {
        throw new WorkoutConflict("这条打卡记录已删除，请重新打卡。");
      }
      const originalHash = originalLogHash(existingByReq);
      if (!originalHash) throw new WorkoutConflict("此旧记录缺少原始提交信息，请刷新核对。");
      if (originalHash !== logCreateHash(input)) {
        throw new WorkoutConflict("本次提交编号已用于其他打卡内容。");
      }
      const exerciseMap = new Map<string, WorkoutExercise>();
      if (existingByReq.exerciseId) {
        const [exRow] = await tx
          .select()
          .from(workoutExercise)
          .where(
            and(
              eq(workoutExercise.userId, userId),
              eq(workoutExercise.id, existingByReq.exerciseId),
            ),
          );
        if (exRow) exerciseMap.set(exRow.id, exerciseDto(exRow));
      }
      const cmp = await computeComparisonInTx(tx, userId, existingByReq);
      return { entry: logDto(existingByReq, exerciseMap, cmp), created: false };
    }

    const [exerciseRow] = await tx
      .select()
      .from(workoutExercise)
      .where(and(eq(workoutExercise.userId, userId), eq(workoutExercise.id, input.exerciseId)));
    if (!exerciseRow) {
      throw new WorkoutNotFound("动作不存在");
    }

    const [sameDayExisting] = await tx
      .select({ id: workoutLog.id })
      .from(workoutLog)
      .where(
        and(
          ownedActiveLog(userId),
          eq(workoutLog.exerciseId, input.exerciseId),
          eq(workoutLog.date, input.date),
        ),
      );
    if (sameDayExisting) {
      throw new WorkoutConflict("该动作当天已打卡，请直接编辑当天记录。");
    }

    const metrics = computeWorkoutMetrics(input.sets);
    const id = randomUUID();
    const timeZone = process.env.APP_TIMEZONE ?? "Asia/Shanghai";

    await tx.insert(workoutLog).values({
      id,
      userId,
      exerciseId: exerciseRow.id,
      seriesId: exerciseRow.id,
      createPayloadHash: logCreateHash(input),
      date: input.date,
      timeZone,
      exerciseName: exerciseRow.name,
      sets: input.sets,
      setCount: metrics.setCount,
      totalReps: metrics.totalReps,
      maxWeightKg: metrics.maxWeightKg.toFixed(2),
      totalVolumeKg: metrics.totalVolumeKg.toFixed(2),
      note: input.note,
      requestId,
      version: 1,
    });

    const [inserted] = await tx
      .select()
      .from(workoutLog)
      .where(and(eq(workoutLog.userId, userId), eq(workoutLog.id, id)));
    const cmp = await computeComparisonInTx(tx, userId, inserted);
    const exerciseMap = new Map<string, WorkoutExercise>([
      [exerciseRow.id, exerciseDto(exerciseRow)],
    ]);
    return { entry: logDto(inserted, exerciseMap, cmp), created: true };
  });
}

export async function updateWorkoutLog(
  userId: string,
  id: string,
  version: number,
  input: WorkoutLogUpdatePayload,
): Promise<WorkoutLogEntry | null> {
  return db.transaction(async (tx) => {
    await lockWorkoutOwner(tx, userId);

    const [existing] = await tx
      .select()
      .from(workoutLog)
      .where(and(ownedActiveLog(userId), eq(workoutLog.id, id)))
      .for("update");
    if (!existing) return null;

    const loadExerciseMap = async (exerciseId: string | null) => {
      const map = new Map<string, WorkoutExercise>();
      if (exerciseId) {
        const [exRow] = await tx
          .select()
          .from(workoutExercise)
          .where(and(eq(workoutExercise.userId, userId), eq(workoutExercise.id, exerciseId)));
        if (exRow) map.set(exRow.id, exerciseDto(exRow));
      }
      return map;
    };

    if (existing.version !== version) {
      if (existing.version === version + 1 && matchesLogUpdateInput(existing, input)) {
        const [exerciseMap, cmp] = await Promise.all([
          loadExerciseMap(existing.exerciseId),
          computeComparisonInTx(tx, userId, existing),
        ]);
        return logDto(existing, exerciseMap, cmp);
      }
      throw new WorkoutConflict("这条记录已在别处更新，请刷新后再试。");
    }

    const metrics = computeWorkoutMetrics(input.sets);
    await tx
      .update(workoutLog)
      .set({
        sets: input.sets,
        setCount: metrics.setCount,
        totalReps: metrics.totalReps,
        maxWeightKg: metrics.maxWeightKg.toFixed(2),
        totalVolumeKg: metrics.totalVolumeKg.toFixed(2),
        note: input.note,
        createPayloadHash: originalLogHash(existing),
        version: version + 1,
        updatedAt: new Date(),
      })
      .where(and(ownedActiveLog(userId), eq(workoutLog.id, id)));

    const [updated] = await tx
      .select()
      .from(workoutLog)
      .where(and(ownedActiveLog(userId), eq(workoutLog.id, id)));

    const [exerciseMap, cmp] = await Promise.all([
      loadExerciseMap(updated.exerciseId),
      computeComparisonInTx(tx, userId, updated),
    ]);
    return logDto(updated, exerciseMap, cmp);
  });
}

export async function deleteWorkoutLog(
  userId: string,
  id: string,
  version: number,
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [row] = await tx
      .select()
      .from(workoutLog)
      .where(and(eq(workoutLog.userId, userId), eq(workoutLog.id, id)))
      .for("update");
    if (!row) return false;

    if (row.deletedAt) {
      if (row.version === version + 1) return true;
      return false;
    }
    if (row.version !== version) {
      throw new WorkoutConflict("这条记录已被修改，请刷新后再删除。");
    }

    await tx
      .update(workoutLog)
      .set({
        deletedAt: new Date(),
        updatedAt: new Date(),
        version: version + 1,
      })
      .where(and(eq(workoutLog.userId, userId), eq(workoutLog.id, id)));
    return true;
  });
}

/* ───────────────────────────── 面板、周复盘与单动作详情 ───────────────────────────── */

async function entriesForWindow(
  reader: WorkoutReader, userId: string, start: string, end: string,
  exerciseMap: Map<string, WorkoutExercise>,
) {
  const rows = await reader.select().from(workoutLog)
    .where(and(ownedActiveLog(userId), between(workoutLog.date, start, end)));
  const comparisons = await comparisonsForWindow(reader, userId, start, rows);
  return rows.map((row) => logDto(row, exerciseMap, comparisons.get(row.id) ?? emptyComparison()));
}

async function previousWorkoutHints(reader: WorkoutReader, userId: string, date: string) {
  const earlier = alias(workoutLog, "earlier");
  const lastId = reader.select({ id: earlier.id }).from(earlier)
    .where(and(
      eq(earlier.userId, userId), eq(earlier.exerciseId, workoutExercise.id),
      lt(earlier.date, date), isNull(earlier.deletedAt),
    )).orderBy(desc(earlier.date)).limit(1);
  const rows = await reader.select({
    exerciseId: workoutExercise.id,
    logId: workoutLog.id,
    date: workoutLog.date,
    sets: workoutLog.sets,
    setCount: workoutLog.setCount,
    totalReps: workoutLog.totalReps,
    maxWeightKg: workoutLog.maxWeightKg,
    totalVolumeKg: workoutLog.totalVolumeKg,
  }).from(workoutExercise)
    .innerJoin(workoutLog, and(eq(workoutLog.userId, userId), eq(workoutLog.id, lastId)))
    .where(eq(workoutExercise.userId, userId));

  const hints: Record<string, WorkoutPreviousHint> = {};
  for (const { exerciseId, ...row } of rows) {
    hints[exerciseId] = {
      ...row, sets: normalizeSets(row.sets),
      maxWeightKg: Number(row.maxWeightKg), totalVolumeKg: Number(row.totalVolumeKg),
    };
  }
  return hints;
}

export async function getWorkoutDashboard(
  userId: string,
  date: string,
  rawWeekStart?: string,
): Promise<WorkoutDashboard> {
  const today = todayStr();
  const timeZone = process.env.APP_TIMEZONE ?? "Asia/Shanghai";

  const currentWeek = getWeekRange(today);
  const requestedWeek = getWeekRange(rawWeekStart ?? date);
  const weekRange =
    requestedWeek.weekStart > currentWeek.weekStart ? currentWeek : requestedWeek;
  const previousWeekStart = shiftDate(weekRange.weekStart, -7);
  const previousWeekEnd = shiftDate(weekRange.weekStart, -1);

  const { exercises, reviewEntries, dayLogs, previousByExercise, recentDays } =
    await db.transaction(async (tx) => {
      const exercises = await listWorkoutExercises(userId, tx);
      const byId = new Map(exercises.map((item) => [item.id, item]));
      const reviewEntries = await entriesForWindow(tx, userId, previousWeekStart, weekRange.weekEnd, byId);
      const dayLogs = date >= previousWeekStart && date <= weekRange.weekEnd
        ? reviewEntries.filter((entry) => entry.date === date)
        : await entriesForWindow(tx, userId, date, date, byId);
      const previousByExercise = await previousWorkoutHints(tx, userId, date);
      const { recentDays } = await getWorkoutNavSummary(userId, today, tx);
      return { exercises, reviewEntries, dayLogs, previousByExercise, recentDays };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });

  const exerciseOrderMap = new Map(exercises.map((item, idx) => [item.id, idx]));

  // 选定日期当天的打卡记录（按动作列表顺序排，已删动作靠后）
  dayLogs.sort((a, b) => {
    const oa = a.exerciseId ? (exerciseOrderMap.get(a.exerciseId) ?? Infinity) : Infinity;
    const ob = b.exerciseId ? (exerciseOrderMap.get(b.exerciseId) ?? Infinity) : Infinity;
    if (oa !== ob) return oa - ob;
    return a.createdAt.localeCompare(b.createdAt);
  });

  // 周复盘：本周与上周汇总 + 本周动作对比明细（日期倒序，同日按动作顺序）
  const weekEntries = reviewEntries
    .filter((entry) => entry.date >= weekRange.weekStart && entry.date <= weekRange.weekEnd)
    .sort((a, b) => {
      if (a.date !== b.date) return b.date.localeCompare(a.date);
      const oa = a.exerciseId ? (exerciseOrderMap.get(a.exerciseId) ?? 99999) : 99999;
      const ob = b.exerciseId ? (exerciseOrderMap.get(b.exerciseId) ?? 99999) : 99999;
      if (oa !== ob) return oa - ob;
      return b.createdAt.localeCompare(a.createdAt);
    });

  const prevWeekEntries = reviewEntries.filter(
    (entry) => entry.date >= previousWeekStart && entry.date <= previousWeekEnd,
  );

  return {
    date,
    today,
    timeZone,
    exercises,
    dayLogs,
    previousByExercise,
    recentDays,
    weekReview: {
      weekStart: weekRange.weekStart,
      weekEnd: weekRange.weekEnd,
      previousWeekStart,
      previousWeekEnd,
      current: buildWeekSummary(weekRange.weekStart, weekRange.weekEnd, weekEntries),
      previous: buildWeekSummary(previousWeekStart, previousWeekEnd, prevWeekEntries),
      entries: weekEntries,
    },
  };
}

export async function getWorkoutExerciseDetail(
  userId: string,
  exerciseId: string,
): Promise<WorkoutExerciseDetail | null> {
  const [exRow] = await db
    .select()
    .from(workoutExercise)
    .where(and(eq(workoutExercise.userId, userId), eq(workoutExercise.id, exerciseId)));
  if (!exRow) return null;

  const exercise = exerciseDto(exRow);
  const rows = await db
    .select()
    .from(workoutLog)
    .where(and(ownedActiveLog(userId), eq(workoutLog.exerciseId, exerciseId)))
    .orderBy(asc(workoutLog.date), asc(workoutLog.createdAt), asc(workoutLog.id));

  const comparisonMap = buildComparisonsForRows(rows);
  const exerciseMap = new Map([[exercise.id, exercise]]);
  const ascEntries = rows.map((row) =>
    logDto(row, exerciseMap, comparisonMap.get(row.id) ?? emptyComparison()),
  );

  let totalSets = 0;
  let bestVolume: WorkoutBestRecord | null = null;
  let bestMaxWeight: WorkoutBestRecord | null = null;

  for (const entry of ascEntries) {
    totalSets += entry.setCount;
    if (!bestVolume || entry.totalVolumeKg > bestVolume.valueKg) {
      bestVolume = { valueKg: entry.totalVolumeKg, date: entry.date, logId: entry.id };
    }
    if (!bestMaxWeight || entry.maxWeightKg > bestMaxWeight.valueKg) {
      bestMaxWeight = { valueKg: entry.maxWeightKg, date: entry.date, logId: entry.id };
    }
  }

  const history = [...ascEntries].reverse();
  return {
    exercise,
    summary: {
      totalSessions: ascEntries.length,
      totalSets,
      bestVolume,
      bestMaxWeight,
      latestComparison: history[0]?.comparison ?? null,
    },
    history,
  };
}

export type WorkoutNavSummary = {
  todayExercises: number;
  todaySets: number;
  recentDays: WorkoutRecentDay[];
};

/** 供应用主布局与顶部周历使用的轻量训练摘要（近 15 天含今天）。 */
export async function getWorkoutNavSummary(
  userId: string,
  today: string,
  reader: WorkoutReader = db,
): Promise<WorkoutNavSummary> {
  const windowStart = shiftDate(today, -14);
  const rows = await reader
    .select({
      date: workoutLog.date,
      setCount: workoutLog.setCount,
      totalVolumeKg: workoutLog.totalVolumeKg,
    })
    .from(workoutLog)
    .where(
      and(
        ownedActiveLog(userId),
        gte(workoutLog.date, windowStart),
        lte(workoutLog.date, today),
      ),
    );

  const recentDateList = Array.from({ length: 15 }, (_, index) => shiftDate(today, -14 + index));
  const recentDays = summarizeWorkoutDays(
    recentDateList,
    rows.map((row) => ({
      date: row.date,
      setCount: row.setCount,
      totalVolumeKg: round2(Number(row.totalVolumeKg)),
    })),
  );
  const todayItem = recentDays.find((item) => item.date === today);
  return {
    todayExercises: todayItem?.exerciseCount ?? 0,
    todaySets: todayItem?.totalSets ?? 0,
    recentDays,
  };
}
