/**
 * 公共食物参考库（bodytrace_food_reference）后台维护服务：
 * - 支持按来源（cfcd/curated/community）、分类与关键词分页检索；
 * - 支持人工新建 curated/community 条目、微调营养值/别名/条码/搜索加权；
 * - 删除默认保护官方 cfcd 条目（需显式 force=true 才允许删除）；历史饮食记录已存营养快照不受影响。
 */
import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  foodReference,
  foodReferenceSources,
  type FoodReferenceRow,
} from "@/db/schema";
import { AdminServiceError, isMysqlDuplicateKeyError } from "@/services/admin";
import { escapeLikePattern, tokenizeFoodQuery } from "@/services/foods";

const FOOD_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/;

function normalizeOptionalText(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function normalizeOptionalBarcode(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  const compact = raw.replace(/\s+/g, "").trim();
  return compact.length > 0 ? compact : null;
}

export const adminListFoodReferencesQuerySchema = z.object({
  q: z.string().trim().max(120).optional().default(""),
  source: z.enum(["all", ...foodReferenceSources]).optional().default("all"),
  category: z.string().trim().max(100).optional().default(""),
  sort: z.enum(["recent", "boost", "name"]).optional().default("recent"),
  page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional().default(20),
});

export const adminCreateFoodReferenceSchema = z
  .object({
    foodCode: z
      .string()
      .trim()
      .min(2)
      .max(32)
      .refine((v) => FOOD_CODE_PATTERN.test(v), {
        message: "foodCode 仅允许 2-32 位字母、数字、下划线或连字符，且以字母或数字开头",
      })
      .optional(),
    name: z.string().trim().min(1, "食物名称不能为空").max(255),
    aliases: z.string().trim().max(255).nullable().optional(),
    englishName: z.string().trim().max(255).nullable().optional(),
    category: z.string().trim().max(100).nullable().optional(),
    calories: z.number().min(0).max(2000),
    protein: z.number().min(0).max(200).optional().default(0),
    carbs: z.number().min(0).max(200).optional().default(0),
    fat: z.number().min(0).max(200).optional().default(0),
    dietaryFiber: z.number().min(0).max(100).nullable().optional(),
    sodiumMg: z.number().min(0).max(100000).nullable().optional(),
    sugar: z.number().min(0).max(200).nullable().optional(),
    servingGrams: z.number().min(1).max(5000).nullable().optional(),
    servingUnit: z.string().trim().max(16).nullable().optional(),
    barcode: z.string().trim().max(32).nullable().optional(),
    source: z.enum(foodReferenceSources).optional().default("curated"),
    searchBoost: z.number().int().min(-100).max(200).optional().default(0),
    edible: z.number().min(0).max(100).nullable().optional(),
  })
  .strict()
  .refine(
    (data) =>
      !(
        typeof data.servingUnit === "string" &&
        data.servingUnit.trim().length > 0 &&
        (data.servingGrams === null || data.servingGrams === undefined)
      ),
    {
      message: "填写单份自然量词时必须同时填写单份克数（1-5000g）",
      path: ["servingGrams"],
    },
  );

export const adminPatchFoodReferenceSchema = z
  .object({
    foodCode: z
      .string()
      .trim()
      .min(2)
      .max(32)
      .refine((v) => FOOD_CODE_PATTERN.test(v), {
        message: "foodCode 仅允许 2-32 位字母、数字、下划线或连字符，且以字母或数字开头",
      })
      .optional(),
    name: z.string().trim().min(1, "食物名称不能为空").max(255).optional(),
    aliases: z.string().trim().max(255).nullable().optional(),
    englishName: z.string().trim().max(255).nullable().optional(),
    category: z.string().trim().max(100).nullable().optional(),
    calories: z.number().min(0).max(2000).nullable().optional(),
    protein: z.number().min(0).max(200).nullable().optional(),
    carbs: z.number().min(0).max(200).nullable().optional(),
    fat: z.number().min(0).max(200).nullable().optional(),
    dietaryFiber: z.number().min(0).max(100).nullable().optional(),
    sodiumMg: z.number().min(0).max(100000).nullable().optional(),
    sugar: z.number().min(0).max(200).nullable().optional(),
    servingGrams: z.number().min(1).max(5000).nullable().optional(),
    servingUnit: z.string().trim().max(16).nullable().optional(),
    barcode: z.string().trim().max(32).nullable().optional(),
    source: z.enum(foodReferenceSources).optional(),
    searchBoost: z.number().int().min(-100).max(200).optional(),
    edible: z.number().min(0).max(100).nullable().optional(),
  })
  .strict()
  .refine((data) => Object.keys(data).length > 0, {
    message: "请至少提供一个要更新的字段",
  })
  .refine(
    (data) =>
      !(
        typeof data.servingUnit === "string" &&
        data.servingUnit.trim().length > 0 &&
        data.servingGrams === null
      ),
    {
      message: "填写单份自然量词时必须同时填写单份克数（1-5000g）",
      path: ["servingGrams"],
    },
  );

export function parsePositiveIntId(rawId: string): number | null {
  if (!/^[1-9]\d{0,9}$/.test(rawId.trim())) return null;
  const parsed = Number.parseInt(rawId.trim(), 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) return null;
  return parsed;
}

export async function listAdminFoodReferences(
  query: z.infer<typeof adminListFoodReferencesQuerySchema>,
): Promise<{
  items: FoodReferenceRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: {
    cfcd: number;
    curated: number;
    community: number;
  };
}> {
  const conditions: SQL[] = [];

  if (query.source !== "all") {
    conditions.push(eq(foodReference.source, query.source));
  }
  if (query.category) {
    const catPattern = `%${escapeLikePattern(query.category.toLowerCase())}%`;
    conditions.push(
      sql`LOWER(COALESCE(${foodReference.category}, '')) LIKE ${catPattern} ESCAPE ${"\\"}`,
    );
  }
  if (query.q) {
    const tokens = tokenizeFoodQuery(query.q);
    for (const token of tokens) {
      const pattern = `%${escapeLikePattern(token)}%`;
      conditions.push(
        sql`(
          LOWER(${foodReference.name}) LIKE ${pattern} ESCAPE ${"\\"}
          OR LOWER(COALESCE(${foodReference.aliases}, '')) LIKE ${pattern} ESCAPE ${"\\"}
          OR LOWER(${foodReference.foodCode}) LIKE ${pattern} ESCAPE ${"\\"}
          OR LOWER(COALESCE(${foodReference.barcode}, '')) LIKE ${pattern} ESCAPE ${"\\"}
          OR LOWER(COALESCE(${foodReference.category}, '')) LIKE ${pattern} ESCAPE ${"\\"}
        )`,
      );
    }
  }

  const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;
  const offset = (query.page - 1) * query.pageSize;

  const orderByClauses =
    query.sort === "boost"
      ? [desc(foodReference.searchBoost), desc(foodReference.id)]
      : query.sort === "name"
        ? [asc(foodReference.name), asc(foodReference.id)]
        : [desc(foodReference.id)];

  const [countRows, sourceRows, items] = await Promise.all([
    db.select({ total: count() }).from(foodReference).where(whereExpr),
    db
      .select({
        source: foodReference.source,
        total: count(),
      })
      .from(foodReference)
      .groupBy(foodReference.source),
    db
      .select()
      .from(foodReference)
      .where(whereExpr)
      .orderBy(...orderByClauses)
      .limit(query.pageSize)
      .offset(offset),
  ]);

  const counts = { cfcd: 0, curated: 0, community: 0 };
  for (const row of sourceRows) {
    if (row.source === "cfcd") counts.cfcd = Number(row.total);
    else if (row.source === "curated") counts.curated = Number(row.total);
    else if (row.source === "community") counts.community = Number(row.total);
  }

  return {
    items,
    total: Number(countRows[0]?.total ?? 0),
    page: query.page,
    pageSize: query.pageSize,
    counts,
  };
}

export async function getAdminFoodReferenceById(
  id: number,
): Promise<FoodReferenceRow | null> {
  const [row] = await db
    .select()
    .from(foodReference)
    .where(eq(foodReference.id, id));
  return row ?? null;
}

export async function createAdminFoodReference(
  input: z.infer<typeof adminCreateFoodReferenceSchema>,
): Promise<FoodReferenceRow> {
  const foodCode =
    input.foodCode ??
    `CUR_${randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;

  const values: typeof foodReference.$inferInsert = {
    foodCode,
    name: input.name,
    aliases: normalizeOptionalText(input.aliases),
    englishName: normalizeOptionalText(input.englishName),
    category: normalizeOptionalText(input.category),
    calories: input.calories,
    protein: input.protein,
    carbs: input.carbs,
    fat: input.fat,
    dietaryFiber: input.dietaryFiber ?? null,
    sodiumMg: input.sodiumMg ?? null,
    sugar: input.sugar ?? null,
    servingGrams: input.servingGrams ?? null,
    servingUnit: normalizeOptionalText(input.servingUnit),
    barcode: normalizeOptionalBarcode(input.barcode),
    source: input.source,
    searchBoost: input.searchBoost,
    edible: input.edible ?? null,
  };

  try {
    return await db.transaction(async (tx) => {
      const [{ id }] = await tx
        .insert(foodReference)
        .values(values)
        .$returningId();
      const [created] = await tx
        .select()
        .from(foodReference)
        .where(eq(foodReference.id, id));
      return created!;
    });
  } catch (err) {
    if (isMysqlDuplicateKeyError(err)) {
      throw new AdminServiceError(
        `参考库编号 ${foodCode} 已存在`,
        "FOOD_CODE_EXISTS",
        409,
      );
    }
    throw err;
  }
}

export async function updateAdminFoodReference(
  id: number,
  patch: z.infer<typeof adminPatchFoodReferenceSchema>,
): Promise<FoodReferenceRow | null> {
  const setValues: Partial<typeof foodReference.$inferInsert> = {};

  if (patch.foodCode !== undefined) setValues.foodCode = patch.foodCode;
  if (patch.name !== undefined) setValues.name = patch.name;
  if (patch.aliases !== undefined) setValues.aliases = normalizeOptionalText(patch.aliases);
  if (patch.englishName !== undefined) {
    setValues.englishName = normalizeOptionalText(patch.englishName);
  }
  if (patch.category !== undefined) setValues.category = normalizeOptionalText(patch.category);
  if (patch.calories !== undefined) setValues.calories = patch.calories;
  if (patch.protein !== undefined) setValues.protein = patch.protein;
  if (patch.carbs !== undefined) setValues.carbs = patch.carbs;
  if (patch.fat !== undefined) setValues.fat = patch.fat;
  if (patch.dietaryFiber !== undefined) setValues.dietaryFiber = patch.dietaryFiber;
  if (patch.sodiumMg !== undefined) setValues.sodiumMg = patch.sodiumMg;
  if (patch.sugar !== undefined) setValues.sugar = patch.sugar;
  if (patch.servingGrams !== undefined) setValues.servingGrams = patch.servingGrams;
  if (patch.servingUnit !== undefined) {
    setValues.servingUnit = normalizeOptionalText(patch.servingUnit);
  }
  if (patch.barcode !== undefined) setValues.barcode = normalizeOptionalBarcode(patch.barcode);
  if (patch.source !== undefined) setValues.source = patch.source;
  if (patch.searchBoost !== undefined) setValues.searchBoost = patch.searchBoost;
  if (patch.edible !== undefined) setValues.edible = patch.edible;

  try {
    return await db.transaction(async (tx) => {
      const [existing] = await tx
        .select({
          id: foodReference.id,
          source: foodReference.source,
          calories: foodReference.calories,
          servingGrams: foodReference.servingGrams,
          servingUnit: foodReference.servingUnit,
        })
        .from(foodReference)
        .where(eq(foodReference.id, id))
        .for("update");
      if (!existing) return null;

      const nextSource = patch.source ?? existing.source;
      const nextCalories =
        patch.calories !== undefined ? patch.calories : existing.calories;
      if (
        patch.calories === null &&
        (nextSource !== "cfcd" || existing.calories !== null)
      ) {
        throw new AdminServiceError(
          "每 100g 热量不能为空",
          "CALORIES_REQUIRED",
          400,
        );
      }

      const nextServingGrams =
        patch.servingGrams !== undefined
          ? patch.servingGrams
          : existing.servingGrams;
      const nextServingUnit =
        patch.servingUnit !== undefined
          ? normalizeOptionalText(patch.servingUnit)
          : existing.servingUnit;

      if (nextServingUnit !== null && nextServingGrams === null) {
        throw new AdminServiceError(
          "填写单份自然量词时必须同时填写单份克数（1-5000g）",
          "INVALID_SERVING_UNIT",
          400,
        );
      }
      if (nextCalories === null && nextSource !== "cfcd") {
        throw new AdminServiceError(
          "精选与众包参考食物必须包含每 100g 热量",
          "CALORIES_REQUIRED",
          400,
        );
      }

      await tx
        .update(foodReference)
        .set(setValues)
        .where(eq(foodReference.id, id));

      const [updated] = await tx
        .select()
        .from(foodReference)
        .where(eq(foodReference.id, id));
      return updated ?? null;
    });
  } catch (err) {
    if (isMysqlDuplicateKeyError(err)) {
      throw new AdminServiceError(
        `参考库编号 ${patch.foodCode ?? ""} 已存在`,
        "FOOD_CODE_EXISTS",
        409,
      );
    }
    throw err;
  }
}

export async function deleteAdminFoodReference(
  id: number,
  options?: { force?: boolean },
): Promise<{ deletedId: number; foodCode: string } | null> {
  return db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: foodReference.id,
        foodCode: foodReference.foodCode,
        source: foodReference.source,
      })
      .from(foodReference)
      .where(eq(foodReference.id, id))
      .for("update");
    if (!existing) return null;

    if (existing.source === "cfcd" && !options?.force) {
      throw new AdminServiceError(
        "官方《中国食物成分表》条目默认受保护，如确需删除请显式传入 force=1",
        "CFCD_DELETE_REQUIRES_FORCE",
        400,
      );
    }

    await tx.delete(foodReference).where(eq(foodReference.id, id));
    return { deletedId: existing.id, foodCode: existing.foodCode };
  });
}
