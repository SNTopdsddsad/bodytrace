/**
 * 饮食记录服务：负责 meal_entry 表的增删改查和每日汇总。
 *
 * “服务层”是专门放业务逻辑的地方：页面（展示）和 API（给 app 调）都调用
 * 这里的函数，保证两边行为完全一致，规则只写一遍。
 */
import { createHash, randomUUID } from "node:crypto";
import { and, asc, desc, eq, gte, inArray, isNull, lte, sql } from "drizzle-orm";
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

type EntryRow = typeof mealEntry.$inferSelect;
type MealEntryDto = MealEntry & { editVersion: string; per100g: MacroLike };

function snapshot({ calories, protein, carbs, fat }: MacroLike, grams: number) {
  return { calories, protein, carbs, fat, grams };
}

/** 固定字段顺序，不依赖 MySQL JSON 的键序。即使整份营养舍入后相同，基准变化仍使旧版本失效。 */
function entryVersion(row: EntryRow) {
  const basis = row.nutritionBasis;
  return createHash("sha256").update(JSON.stringify([
    row.userId, row.id, row.date, row.mealType, row.mealTime, row.createdAt,
    row.foodId, row.referenceCode, row.name, snapshot(row, row.grams),
    basis && snapshot(basis, basis.grams),
  ])).digest("hex");
}

function per100g(value: number, grams: number) {
  return grams === 100 ? value : value * 100 / grams;
}

/** 返回本人编辑所需的每 100g 原始精度，隐藏内部基准的存储结构。 */
export function mealEntryDto(row: EntryRow): MealEntryDto {
  const { nutritionBasis, ...entry } = row;
  const basis = nutritionBasis ?? entry;
  return {
    ...entry,
    editVersion: entryVersion(row),
    per100g: {
      calories: per100g(basis.calories, basis.grams), protein: per100g(basis.protein, basis.grams),
      carbs: per100g(basis.carbs, basis.grams), fat: per100g(basis.fat, basis.grams),
    },
  };
}

const gramsSchema = z.number().min(1).max(5000);
const nutrientSchema = z.number().min(0).max(200);
const versionSchema = z.string().regex(/^[0-9a-f]{64}$/);
const editableFields = {
  name: z.string().trim().min(1).max(100),
  grams: gramsSchema,
  calories: z.number().min(0).max(2000),
  protein: nutrientSchema,
  carbs: nutrientSchema,
  fat: nutrientSchema,
};

const mealCreateByFoodSchema = mealWriteSlotSchema.extend({
  foodId: z.string().uuid(),
  grams: gramsSchema,
});

/** 公共食物参考库直记（模式 3）：按 referenceCode 读取公共库营养基准并保存快照，绝不往个人库克隆副本。 */
const mealCreateByReferenceSchema = mealWriteSlotSchema.extend({
  referenceCode: z.string().trim().min(1).max(32),
  grams: gramsSchema,
});

/** 一次性快照记餐：不先写入个人食物库，按每 100g 营养基准折算并保存快照。 */
const mealCreateSnapshotSchema = mealWriteSlotSchema.extend({
  foodId: z.null().optional(),
  referenceCode: z.null().optional(),
  ...editableFields,
  protein: nutrientSchema.default(0),
  carbs: nutrientSchema.default(0),
  fat: nutrientSchema.default(0),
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

const mealEditSchema = z.strictObject({
  expectedVersion: versionSchema,
  changes: z.strictObject(editableFields).partial()
    .refine(fields => Object.values(fields).some(value => value !== undefined), "请至少修改一个字段。")
    .meta({ minProperties: 1 }),
});

/** 旧版克数、移餐和带版本的单条编辑互斥。未传入的营养字段没有默认值。 */
export const mealPatchSchema = z.union([
  z.strictObject({ grams: gramsSchema }),
  mealMoveSchema,
  mealEditSchema,
], { error: "请单独提交份量、餐次变更，或带原记录版本的修改内容。" });

export class MealEntryConflict extends Error {}
export class MealEntryFutureDate extends Error {}

export const mealClearSchema = mealSlotSchema.extend({
  version: versionSchema,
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
): Promise<MealEntryDto | null> {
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
    const [row] = await tx.select().from(mealEntry).where(and(eq(mealEntry.id, id), eq(mealEntry.userId, userId)));
    return row;
  });
  return row ? mealEntryDto(row) : null;
}

type EntryChanges = z.infer<typeof mealEditSchema>["changes"];
type EntryPatch = Partial<Pick<EntryRow, keyof EntryChanges | "nutritionBasis" | "mealType">>;

/** 不从舍入后的总量反推已有营养基准。旧记录首次改份量或营养时，以原始份量为基准。 */
function changedFields(row: EntryRow, input: z.infer<typeof mealPatchSchema>): EntryPatch {
  if ("mealType" in input) {
    if (row.mealType === input.mealType) return {};
    if (row.mealType !== input.expectedMealType) {
      throw new MealEntryConflict("记录所属餐次已变化，请刷新后重试。");
    }
    return { mealType: input.mealType };
  }
  if ("changes" in input && entryVersion(row) !== input.expectedVersion) {
    throw new MealEntryConflict("记录已被修改，请核对最新内容后再编辑。");
  }
  const changes: EntryChanges = "changes" in input ? input.changes : input;
  const patch: EntryPatch = {};
  if (changes.name !== undefined && changes.name !== row.name) patch.name = changes.name;
  if (changes.grams !== undefined && changes.grams !== row.grams) patch.grams = changes.grams;

  const nutrients = ["calories", "protein", "carbs", "fat"] as const;
  const edited: (keyof MacroLike)[] = [];
  const original = row.nutritionBasis ?? row;
  const basis = snapshot(original, original.grams);
  for (const key of nutrients) {
    const value = changes[key];
    if (value === undefined || value === per100g(original[key], original.grams)) continue;
    basis[key] = basis.grams === 100 ? value : value * basis.grams / 100;
    edited.push(key);
  }
  if (patch.grams === undefined && !edited.length) return patch;
  if (edited.length || !row.nutritionBasis) patch.nutritionBasis = basis;
  // 份量变化时整份重新折算，否则连未编辑分量的历史舍入结果都保持原样。
  const totals = scaleMacro(basis, patch.grams ?? row.grams, basis.grams);
  for (const key of patch.grams === undefined ? edited : nutrients) patch[key] = totals[key];
  return patch;
}

/** 所有编辑只写原记录。与整餐清空、复用保持相同加锁顺序，锁内核对本人记录及版本。 */
export async function editEntry(
  userId: string,
  id: string,
  input: z.infer<typeof mealPatchSchema>,
): Promise<MealEntryDto | null> {
  return db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    const owned = and(eq(mealEntry.id, id), eq(mealEntry.userId, userId));
    const [entry] = await tx.select().from(mealEntry).where(owned).for("update");
    if (!entry) return null;
    if (entry.date > todayStr()) throw new MealEntryFutureDate("不能修改未来日期的记录。");
    const patch = changedFields(entry, input);
    if (!Object.keys(patch).length) return mealEntryDto(entry);
    await tx.update(mealEntry).set(patch).where(owned);
    const [updated] = await tx.select().from(mealEntry).where(owned);
    return mealEntryDto(updated);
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
  versions: string[], photos: { id: string }[],
) {
  const photoIds = photos.map(({ id }) => id).sort();
  return createHash("sha256").update(JSON.stringify([userId, date, mealType, versions.sort(), photoIds])).digest("hex");
}

export async function clearMeal(userId: string, { date, mealType, version }: z.infer<typeof mealClearSchema>) {
  const result = await db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    const entryFilter = and(eq(mealEntry.userId, userId), eq(mealEntry.date, date), eq(mealEntry.mealType, mealType));
    const photoFilter = and(eq(mealPhoto.userId, userId), eq(mealPhoto.date, date), eq(mealPhoto.mealType, mealType), isNull(mealPhoto.deletedAt));
    const entries = await tx.select().from(mealEntry)
      .where(entryFilter).for("update");
    const photos = await tx.select({ id: mealPhoto.id, objectKey: mealPhoto.objectKey, thumbKey: mealPhoto.thumbKey })
      .from(mealPhoto).where(photoFilter).for("update");
    if (mealVersion(userId, date, mealType, entries.map(entryVersion), photos) !== version) return null;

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
): Promise<MealEntryDto[]> {
  const entries = await db
    .select()
    .from(mealEntry)
    .where(and(eq(mealEntry.userId, userId), eq(mealEntry.date, date)))
    .orderBy(asc(mealEntry.createdAt), asc(mealEntry.id));
  return entries.map(mealEntryDto);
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
): Promise<{ entries: MealEntryDto[]; created: boolean }> {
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
        .select()
        .from(mealEntry)
        .where(and(eq(mealEntry.userId, userId), inArray(mealEntry.id, savedIds)));
      if (existingRows.length === 0) {
        throw new MealCopyConflict("这次复用的记录已删除，请重新操作。");
      }
      const byId = new Map(existingRows.map((row) => [row.id, row]));
      const ordered = savedIds
        .map((id) => byId.get(id))
        .filter(row => row !== undefined)
        .map(mealEntryDto);
      return { entries: ordered, created: false };
    }

    const sourceRows = await tx
      .select()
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
      .select()
      .from(mealEntry)
      .where(and(eq(mealEntry.userId, userId), inArray(mealEntry.id, entryIds)));
    const byId = new Map(insertedRows.map((row) => [row.id, row]));
    const ordered = entryIds
      .map((id) => byId.get(id))
      .filter(row => row !== undefined)
      .map(mealEntryDto);
    return { entries: ordered, created: true };
  });
}

export type DaySummary = {
  date: string;
  /** 按餐次分组的记录 */
  byMeal: { mealType: MealType; label: string; version: string; entries: MealEntryDto[]; photos: MealPhotoDto[] }[];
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
      version: mealVersion(userId, date, mealType, mealEntries.map(entry => entry.editVersion), mealPhotos),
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
