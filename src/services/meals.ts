/**
 * 饮食记录服务：负责 meal_entry 表的增删改查和每日汇总。
 *
 * “服务层”是专门放业务逻辑的地方：页面（展示）和 API（给 app 调）都调用
 * 这里的函数，保证两边行为完全一致，规则只写一遍。
 */
import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, getTableColumns, gte, inArray, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { food, foodReference, mealCopyRequest, mealEntry, mealPhoto, user } from "@/db/schema";
import { shiftDate, todayStr } from "@/lib/date";
import {
  RECENT_MEALS_DEFAULT_DAYS,
  RECENT_MEALS_MAX_DAYS,
  groupRecentMealEntries,
  mealCopySchema,
  type RecentMealGroup,
} from "@/lib/meal-reuse";
import { MEAL_ORDER, MEAL_LABELS, ZERO_MACRO, addMacro, round1, scaleMacro } from "@/lib/nutrition";
import type { MacroLike, MealType } from "@/lib/nutrition";
import { getGoals } from "./goals";
import type { MealEntry } from "@/db/schema";
import type { MealPhotoDto } from "@/lib/meal-photo";
import { deletePhotoObjectsBestEffort, getPhotosForDay } from "./meal-photos";
import { mealSlotSchema, mealWriteSlotSchema } from "./meal-slot";

const { nutritionBasis, ...entryColumns } = getTableColumns(mealEntry);

function snapshot({ calories, protein, carbs, fat }: MacroLike, grams: number) {
  return { calories, protein, carbs, fat, grams };
}

const mealCreateByFoodSchema = mealWriteSlotSchema.extend({
  foodId: z.string().uuid(),
  grams: z.number().min(1).max(5000),
});

/** 公共食物参考库直记（模式 3）：按 referenceCode 读取公共库营养基准并保存快照，绝不往个人库克隆副本。 */
const mealCreateByReferenceSchema = mealWriteSlotSchema.extend({
  referenceCode: z.string().trim().min(1).max(32),
  grams: z.number().min(1).max(5000),
});

/** 一次性快照记餐：不先写入个人食物库，按每 100g 营养基准折算并保存快照。 */
const mealCreateSnapshotSchema = mealWriteSlotSchema.extend({
  foodId: z.null().optional(),
  referenceCode: z.null().optional(),
  name: z.string().trim().min(1).max(100),
  grams: z.number().min(1).max(5000),
  calories: z.number().min(0).max(2000),
  protein: z.number().min(0).max(200).default(0),
  carbs: z.number().min(0).max(200).default(0),
  fat: z.number().min(0).max(200).default(0),
});

/** API 入参校验：支持按个人食物库 foodId、公共参考库 referenceCode 或一次性每 100g 营养快照记餐。 */
export const mealCreateSchema = z.union([
  mealCreateByFoodSchema,
  mealCreateByReferenceSchema,
  mealCreateSnapshotSchema,
]);

const mealMoveSchema = z.strictObject({
  mealType: mealSlotSchema.shape.mealType,
  expectedMealType: mealSlotSchema.shape.mealType,
});

/** 改份量与移餐互斥，移动不接收客户端传入的营养、日期或时间。 */
export const mealPatchSchema = z.union([
  z.strictObject({ grams: z.number().min(1).max(5000) }),
  mealMoveSchema,
], { error: "请单独提交 1–5000 克的份量，或同时指定原餐次与目标餐次。" });

export class MealMoveConflict extends Error {}
export class MealMoveFutureDate extends Error {}

export const mealClearSchema = mealSlotSchema.extend({
  version: z.string().regex(/^[0-9a-f]{64}$/),
}).strict();

export { mealCopySchema };

export class MealCopyNotFound extends Error {}
export class MealCopyConflict extends Error {}

function mealCopyPayloadHash(input: z.infer<typeof mealCopySchema>): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        date: input.date,
        mealType: input.mealType,
        mealTime: input.mealTime,
        sourceDate: input.sourceDate,
        sourceMealType: input.sourceMealType,
      }),
    )
    .digest("hex");
}

/** 添加一条饮食记录：按个人食物库、公共参考库或一次性每 100g 营养基准折算 → 存快照。 */
export async function addEntry(
  userId: string,
  input: z.infer<typeof mealCreateSchema>,
): Promise<MealEntry | null> {
  let foodId: string | null = null;
  let referenceCode: string | null = null;
  let name: string;
  let basis: MacroLike;

  if ("foodId" in input && typeof input.foodId === "string") {
    // 模式 1：只能吃自己食物库里的东西（同时校验归属和数据存在）
    const [f] = await db
      .select()
      .from(food)
      .where(and(eq(food.id, input.foodId), eq(food.userId, userId)));
    if (!f) return null;
    foodId = f.id;
    name = f.name;
    basis = f;
  } else if ("referenceCode" in input && typeof input.referenceCode === "string") {
    // 模式 3：直接读取公共食物参考库计算快照，绝不往个人食物库插入克隆记录
    const [ref] = await db
      .select()
      .from(foodReference)
      .where(eq(foodReference.foodCode, input.referenceCode));
    if (!ref || ref.calories == null || !Number.isFinite(ref.calories)) {
      return null;
    }
    referenceCode = ref.foodCode;
    name = ref.name;
    basis = {
      calories: ref.calories,
      protein: ref.protein ?? 0,
      carbs: ref.carbs ?? 0,
      fat: ref.fat ?? 0,
    };
  } else if ("name" in input) {
    // 模式 2：一次性每 100g 营养快照
    name = input.name;
    basis = {
      calories: input.calories,
      protein: input.protein,
      carbs: input.carbs,
      fat: input.fat,
    };
  } else {
    return null;
  }

  const macro = scaleMacro(basis, input.grams);
  const row = await db.transaction(async (tx) => {
    // 与整餐清空、复用及照片写入按相同顺序获取用户锁。
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    const [{ id }] = await tx
      .insert(mealEntry)
      .values({
        userId,
        date: input.date,
        mealType: input.mealType,
        mealTime: input.mealTime,
        foodId,
        referenceCode,
        name,
        grams: input.grams,
        nutritionBasis: snapshot(basis, 100),
        // 存写入时刻的快照：以后食物库改了/删了，历史记录不变
        calories: macro.calories,
        protein: macro.protein,
        carbs: macro.carbs,
        fat: macro.fat,
      })
      .$returningId();
    const [row] = await tx.select(entryColumns).from(mealEntry).where(and(eq(mealEntry.id, id), eq(mealEntry.userId, userId)));
    return row;
  });
  return row ?? null;
}

/** 修改某条记录的克数：营养值从固定基准折算（对已删食物的记录同样有效）。 */
export async function updateEntryGrams(
  userId: string,
  id: string,
  grams: number,
): Promise<MealEntry | null> {
  const row = await db.transaction(async (tx) => {
    const [entry] = await tx
      .select({ ...entryColumns, nutritionBasis })
      .from(mealEntry)
      .where(and(eq(mealEntry.id, id), eq(mealEntry.userId, userId)))
      .for("update");
    if (!entry) return null;

    // 旧记录首次修改时固定已有的克数和营养值，食物可能早已变更或删除。
    const basis = entry.nutritionBasis ?? snapshot(entry, entry.grams);
    await tx
      .update(mealEntry)
      .set({
        grams,
        nutritionBasis: basis,
        ...scaleMacro(basis, grams, basis.grams),
      })
      .where(and(eq(mealEntry.id, id), eq(mealEntry.userId, userId)));
    const [row] = await tx.select(entryColumns).from(mealEntry).where(and(eq(mealEntry.id, id), eq(mealEntry.userId, userId)));
    return row ?? null;
  });
  return row;
}

/** 只更新原记录的餐次，保留当时的食物、营养基准及时间。餐照仍归原餐次。 */
export async function moveEntry(
  userId: string,
  id: string,
  { mealType, expectedMealType }: z.infer<typeof mealMoveSchema>,
): Promise<MealEntry | null> {
  return db.transaction(async (tx) => {
    // 与整餐清空及复用保持相同的加锁顺序，避免移动时漏掉来源或目标餐次的版本变化。
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    const owned = and(eq(mealEntry.id, id), eq(mealEntry.userId, userId));
    const [entry] = await tx.select(entryColumns).from(mealEntry).where(owned).for("update");
    if (!entry) return null;
    if (entry.date > todayStr()) throw new MealMoveFutureDate("不能移动未来日期的记录。");
    // 请求成功但回执丢失时，重试同一目标可直接确认；其他设备移到第三餐则需重新核对。
    if (entry.mealType === mealType) return entry;
    if (entry.mealType !== expectedMealType) {
      throw new MealMoveConflict("记录所属餐次已变化，请刷新后重试。");
    }

    await tx.update(mealEntry).set({ mealType }).where(owned);
    const [moved] = await tx.select(entryColumns).from(mealEntry).where(owned);
    return moved ?? null;
  });
}

export async function deleteEntry(userId: string, id: string) {
  const [result] = await db.delete(mealEntry)
    .where(and(eq(mealEntry.id, id), eq(mealEntry.userId, userId)));
  return result.affectedRows > 0;
}

/** 仅使用已保存的内容生成版本，签名图片地址刷新或查询顺序变化均不影响确认。 */
function mealVersion(
  userId: string, date: string, mealType: MealType,
  entries: Pick<MealEntry, "id" | "grams">[], photos: { id: string }[],
) {
  const portions = entries.map(({ id, grams }) => [id, grams] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  const photoIds = photos.map(({ id }) => id).sort();
  return createHash("sha256").update(JSON.stringify([userId, date, mealType, portions, photoIds])).digest("hex");
}

export async function clearMeal(userId: string, { date, mealType, version }: z.infer<typeof mealClearSchema>) {
  const result = await db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    const entryFilter = and(eq(mealEntry.userId, userId), eq(mealEntry.date, date), eq(mealEntry.mealType, mealType));
    const photoFilter = and(eq(mealPhoto.userId, userId), eq(mealPhoto.date, date), eq(mealPhoto.mealType, mealType), isNull(mealPhoto.deletedAt));
    const entries = await tx.select({ id: mealEntry.id, grams: mealEntry.grams }).from(mealEntry)
      .where(entryFilter).for("update");
    const photos = await tx.select({ id: mealPhoto.id, objectKey: mealPhoto.objectKey, thumbKey: mealPhoto.thumbKey })
      .from(mealPhoto).where(photoFilter).for("update");
    if (mealVersion(userId, date, mealType, entries, photos) !== version) return null;

    if (entries.length) await tx.delete(mealEntry).where(entryFilter);
    if (photos.length) await tx.update(mealPhoto).set({ deletedAt: new Date() }).where(photoFilter);
    return {
      cleared: { mealEntries: entries.length, mealPhotos: photos.length },
      keys: photos.flatMap(({ objectKey, thumbKey }) => [objectKey, thumbKey]),
    };
  });
  if (!result) return null;
  if (result.keys.length) await deletePhotoObjectsBestEffort(result.keys);
  return result.cleared;
}

/** 某一天的全部记录，按创建顺序排列。 */
export async function getDayEntries(
  userId: string,
  date: string,
): Promise<MealEntry[]> {
  const entries = await db
    .select(entryColumns)
    .from(mealEntry)
    .where(and(eq(mealEntry.userId, userId), eq(mealEntry.date, date)))
    .orderBy(asc(mealEntry.createdAt), asc(mealEntry.id));
  return entries;
}

/**
 * 查询某日期往前近 N 天（含当天）的历史餐次摘要，按日期倒序、餐次正序排列。
 * 若指定 mealType，只返回该餐次且自动排除 (date, mealType) 自身。
 */
export async function getRecentMeals(
  userId: string,
  date: string,
  options?: { days?: number; mealType?: MealType },
): Promise<RecentMealGroup[]> {
  const days = Math.max(
    1,
    Math.min(RECENT_MEALS_MAX_DAYS, Math.trunc(options?.days ?? RECENT_MEALS_DEFAULT_DAYS)),
  );
  const fromDate = shiftDate(date, -(days - 1));
  const conditions = [
    eq(mealEntry.userId, userId),
    gte(mealEntry.date, fromDate),
    lte(mealEntry.date, date),
  ];
  if (options?.mealType) {
    conditions.push(eq(mealEntry.mealType, options.mealType));
  }

  const rows = await db
    .select({
      id: mealEntry.id,
      date: mealEntry.date,
      mealType: mealEntry.mealType,
      foodId: mealEntry.foodId,
      name: mealEntry.name,
      grams: mealEntry.grams,
      calories: mealEntry.calories,
      protein: mealEntry.protein,
      carbs: mealEntry.carbs,
      fat: mealEntry.fat,
    })
    .from(mealEntry)
    .where(and(...conditions))
    .orderBy(desc(mealEntry.date), asc(mealEntry.createdAt), asc(mealEntry.id));

  return groupRecentMealEntries(
    rows,
    options?.mealType ? { excludeSlot: { date, mealType: options.mealType } } : undefined,
  );
}

/**
 * 原子复制历史某一餐到目标日期与餐次：
 * - 沿用源记录当时的名称与营养基准（支持已删食物、旧行回填基准及 AI 一次性快照）；
 * - 仅复制食物条目，不复制餐次照片；
 * - 按 (userId, requestId) 幂等，与一键清空共享用户行锁顺序。
 */
export async function copyMealEntries(
  userId: string,
  input: z.infer<typeof mealCopySchema>,
): Promise<{ entries: MealEntry[]; created: boolean }> {
  const payloadHash = mealCopyPayloadHash(input);

  return db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId))
      .for("update");
    if (!owner) {
      throw new MealCopyNotFound("用户不存在");
    }

    const [existingRequest] = await tx
      .select()
      .from(mealCopyRequest)
      .where(
        and(
          eq(mealCopyRequest.userId, userId),
          eq(mealCopyRequest.requestId, input.requestId),
        ),
      );

    if (existingRequest) {
      if (existingRequest.payloadHash !== payloadHash) {
        throw new MealCopyConflict("本次复用请求标识已用于其他餐次，请重新操作。");
      }
      const savedIds = Array.isArray(existingRequest.entryIds) ? existingRequest.entryIds : [];
      if (savedIds.length === 0) {
        throw new MealCopyConflict("这次复用的记录已删除，请重新操作。");
      }
      const existingRows = await tx
        .select(entryColumns)
        .from(mealEntry)
        .where(and(eq(mealEntry.userId, userId), inArray(mealEntry.id, savedIds)));
      if (existingRows.length === 0) {
        throw new MealCopyConflict("这次复用的记录已删除，请重新操作。");
      }
      const byId = new Map(existingRows.map((row) => [row.id, row]));
      const ordered = savedIds
        .map((id) => byId.get(id))
        .filter((row): row is MealEntry => row !== undefined);
      return { entries: ordered, created: false };
    }

    const sourceRows = await tx
      .select({ ...entryColumns, nutritionBasis })
      .from(mealEntry)
      .where(
        and(
          eq(mealEntry.userId, userId),
          eq(mealEntry.date, input.sourceDate),
          eq(mealEntry.mealType, input.sourceMealType),
        ),
      )
      .orderBy(asc(mealEntry.createdAt), asc(mealEntry.id));

    if (sourceRows.length === 0) {
      throw new MealCopyNotFound("该历史餐次没有可复用的食物记录");
    }

    const referencedFoodIds = Array.from(
      new Set(
        sourceRows
          .map((row) => row.foodId)
          .filter((foodId): foodId is string => typeof foodId === "string"),
      ),
    );
    const aliveFoodIds = new Set<string>();
    if (referencedFoodIds.length > 0) {
      const foodRows = await tx
        .select({ id: food.id })
        .from(food)
        .where(and(eq(food.userId, userId), inArray(food.id, referencedFoodIds)))
        .for("share");
      for (const row of foodRows) aliveFoodIds.add(row.id);
    }

    const baseTimeMs = Date.now();
    const newEntries = sourceRows.map((source, index) => {
      const id = randomUUID();
      const basis = source.nutritionBasis ?? snapshot(source, source.grams);
      return {
        id,
        userId,
        date: input.date,
        mealType: input.mealType,
        mealTime: input.mealTime,
        foodId: source.foodId && aliveFoodIds.has(source.foodId) ? source.foodId : null,
        referenceCode: source.referenceCode ?? null,
        name: source.name,
        grams: source.grams,
        nutritionBasis: basis,
        calories: source.calories,
        protein: source.protein,
        carbs: source.carbs,
        fat: source.fat,
        createdAt: new Date(baseTimeMs + index),
      };
    });

    await tx.insert(mealEntry).values(newEntries);
    const entryIds = newEntries.map((row) => row.id);
    await tx.insert(mealCopyRequest).values({
      userId,
      requestId: input.requestId,
      payloadHash,
      entryIds,
    });

    const insertedRows = await tx
      .select(entryColumns)
      .from(mealEntry)
      .where(and(eq(mealEntry.userId, userId), inArray(mealEntry.id, entryIds)));
    const byId = new Map(insertedRows.map((row) => [row.id, row]));
    const ordered = entryIds
      .map((id) => byId.get(id))
      .filter((row): row is MealEntry => row !== undefined);
    return { entries: ordered, created: true };
  });
}

export type DaySummary = {
  date: string;
  /** 按餐次分组的记录 */
  byMeal: { mealType: MealType; label: string; version: string; entries: MealEntry[]; photos: MealPhotoDto[] }[];
  /** 全天合计 */
  totals: MacroLike;
  goals: { calories: number; protein: number; carbs: number; fat: number };
  /** 固定为 base：目标只取每日目标。字段保留，兼容按原契约读取的客户端。 */
  goalSource: "base";
};

/** 页面首页用的“某天汇总”：记录 + 合计 + 目标一次拿全（目标取每日目标）。 */
export async function getDaySummary(userId: string, date: string): Promise<DaySummary> {
  const [entries, goals, photos] = await Promise.all([
    getDayEntries(userId, date),
    getGoals(userId),
    getPhotosForDay(userId, date),
  ]);

  const totals = entries.reduce((acc, e) => addMacro(acc, e), ZERO_MACRO);

  const byMeal = MEAL_ORDER.map((mealType) => {
    const mealEntries = entries.filter((e) => e.mealType === mealType);
    const mealPhotos = photos.get(mealType) ?? [];
    return {
      mealType, label: MEAL_LABELS[mealType], entries: mealEntries, photos: mealPhotos,
      version: mealVersion(userId, date, mealType, mealEntries, mealPhotos),
    };
  });

  return {
    date,
    byMeal,
    totals,
    goals,
    goalSource: "base",
  };
}

/** 按天聚合营养合计（趋势图用），只返回有记录的日期。 */
export async function getDailyTotals(userId: string, fromDate: string, toDate: string) {
  const rows = await db
    .select({
      date: mealEntry.date,
      calories: sql<number>`sum(${mealEntry.calories})`,
      protein: sql<number>`sum(${mealEntry.protein})`,
      carbs: sql<number>`sum(${mealEntry.carbs})`,
      fat: sql<number>`sum(${mealEntry.fat})`,
    })
    .from(mealEntry)
    .where(
      and(
        eq(mealEntry.userId, userId),
        gte(mealEntry.date, fromDate),
        lte(mealEntry.date, toDate),
      ),
    )
    .groupBy(mealEntry.date);

  // 聚合结果统一转成数字，保持现有 API 的数值契约。
  return rows.map((r) => ({
    date: r.date,
    calories: round1(Number(r.calories)),
    protein: round1(Number(r.protein)),
    carbs: round1(Number(r.carbs)),
    fat: round1(Number(r.fat)),
  }));
}
