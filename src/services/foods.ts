/**
 * 食物库与众包候选池服务：
 * 1. 支持多关键词分词、品牌/别名联合匹配与多级相关性计分排序；
 * 2. 新建食物支持自然量词（servingUnit）与静默扩展营养字段，内置防连点幂等去重；
 * 3. 带品牌或条形码的包装食物创建时自动脱敏聚合至 bodytrace_food_submission 待审池；
 * 4. 提供受管理员鉴权保护的候选池查询、审核发布入公共库与驳回拉黑能力。
 */
import { randomUUID } from "node:crypto";
import { and, asc, count, desc, eq, max, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import {
  food,
  foodCaptureSources,
  foodReference,
  foodSubmission,
  foodSubmissionStatuses,
  mealEntry,
  type Food,
  type FoodReferenceRow,
  type FoodSubmissionRow,
} from "@/db/schema";
export { requireAdminAccess } from "@/lib/admin-auth";

const MAX_QUERY_TOKENS = 4;

/** 转义 SQL LIKE 通配符（\、%、_），防止用户输入特殊字符导致全表误匹配。 */
export function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, "\\$&");
}

/** 将搜索词按空白拆分为最多 4 个归一化小写关键词（AND 关系）。 */
export function tokenizeFoodQuery(raw: string): string[] {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return [];
  const parts = trimmed.split(/\s+/u).filter(Boolean);
  return [...new Set(parts)].slice(0, MAX_QUERY_TOKENS);
}

function splitAliases(aliases?: string | null): string[] {
  if (!aliases) return [];
  return aliases
    .split(/[,，、;；|/]+/u)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * 个人食物库相关性评分纯函数（与 SQL ORDER BY 规则保持同构，便于离线测试核验）。
 * 未命中全部拆词 token 时返回 -Infinity。
 */
export function scorePersonalFoodMatch(
  item: { name: string; brand?: string | null; isFavorite?: boolean },
  query: string,
): number {
  const tokens = tokenizeFoodQuery(query);
  if (tokens.length === 0) return item.isFavorite ? 1000 : 0;

  const nameLower = item.name.trim().toLowerCase();
  const brandLower = (item.brand ?? "").trim().toLowerCase();
  for (const token of tokens) {
    if (!nameLower.includes(token) && !brandLower.includes(token)) {
      return Number.NEGATIVE_INFINITY;
    }
  }

  const fullQuery = query.trim().toLowerCase();
  let score = item.isFavorite ? 1000 : 0;
  if (nameLower === fullQuery) {
    score += 100;
  } else if (nameLower.startsWith(fullQuery) || (brandLower && brandLower.startsWith(fullQuery))) {
    score += 60;
  }
  score -= Array.from(item.name.trim()).length;
  return score;
}

/**
 * 公共食物参考库多级相关性评分纯函数（对齐设计方案 2.1）：
 * score = (精确命中 name ? 100 : 0) + (精确命中 alias ? 85 : 0)
 *       + (前缀命中 name ? 60 : 0) + (前缀命中 alias ? 35 : 0)
 *       + searchBoost - CHAR_LENGTH(name)
 */
export function scoreReferenceFoodMatch(
  item: { name: string; aliases?: string | null; searchBoost?: number | null },
  query: string,
): number {
  const tokens = tokenizeFoodQuery(query);
  if (tokens.length === 0) return Number.NEGATIVE_INFINITY;

  const nameLower = item.name.trim().toLowerCase();
  const aliasesRawLower = (item.aliases ?? "").trim().toLowerCase();
  const aliasList = splitAliases(item.aliases);

  for (const token of tokens) {
    if (!nameLower.includes(token) && !aliasesRawLower.includes(token)) {
      return Number.NEGATIVE_INFINITY;
    }
  }

  const fullQuery = query.trim().toLowerCase();
  let score = 0;
  if (nameLower === fullQuery) score += 100;
  if (aliasList.includes(fullQuery)) score += 85;
  if (nameLower.startsWith(fullQuery)) score += 60;
  if (aliasList.some((alias) => alias.startsWith(fullQuery))) score += 35;
  score += item.searchBoost ?? 0;
  score -= Array.from(item.name.trim()).length;
  return score;
}

/**
 * 生成众包候选池归一化去重键：
 * - 优先使用条形码：`barcode:<lower(barcode)>`
 * - 无条形码但有品牌时：`bn:<lower(brand)>|<lower(name)>`
 * - 无品牌且无条码（如家庭私房菜）返回 null，不投递至公共候选池。
 */
export function buildFoodSubmissionDedupeKey(input: {
  name: string;
  brand?: string | null;
  barcode?: string | null;
}): string | null {
  const cleanBarcode = (input.barcode ?? "").replace(/\s+/g, "").trim().toLowerCase();
  if (cleanBarcode.length > 0) {
    return `barcode:${cleanBarcode}`.slice(0, 191);
  }
  const cleanBrand = (input.brand ?? "").trim().toLowerCase();
  const cleanName = input.name.trim().toLowerCase();
  if (cleanBrand.length > 0 && cleanName.length > 0) {
    return `bn:${cleanBrand}|${cleanName}`.slice(0, 191);
  }
  return null;
}

function normalizeOptionalText(value?: string | null): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export const foodInputSchema = z.object({
  name: z.string().trim().min(1).max(100),
  brand: z.string().trim().max(100).optional().nullable(),
  calories: z.number().min(0).max(2000),
  protein: z.number().min(0).max(200).default(0),
  carbs: z.number().min(0).max(200).default(0),
  fat: z.number().min(0).max(200).default(0),
  servingGrams: z.number().min(1).max(5000).optional().nullable(),
  servingUnit: z.string().trim().max(16).optional().nullable(),
  sodiumMg: z.number().min(0).max(100000).optional().nullable(),
  dietaryFiber: z.number().min(0).max(100).optional().nullable(),
  sugar: z.number().min(0).max(200).optional().nullable(),
  ingredients: z.string().trim().max(1000).optional().nullable(),
  barcode: z.string().trim().max(32).optional().nullable(),
  captureSource: z.enum(foodCaptureSources).optional().nullable(),
});

export const foodPatchSchema = foodInputSchema
  .omit({ captureSource: true })
  .partial()
  .extend({
    // PATCH 没有提交的字段保持原值，不能沿用新建表单的零值默认项。
    protein: foodInputSchema.shape.protein.removeDefault().optional(),
    carbs: foodInputSchema.shape.carbs.removeDefault().optional(),
    fat: foodInputSchema.shape.fat.removeDefault().optional(),
    isFavorite: z.boolean().optional(),
    captureSource: z.enum(foodCaptureSources).optional().nullable(),
  });

export async function countFoods(userId: string): Promise<number> {
  const [row] = await db.select({ value: count() }).from(food).where(eq(food.userId, userId));
  return row?.value ?? 0;
}

export async function listFoods(userId: string, q?: string, favorite?: boolean) {
  const conditions = [eq(food.userId, userId)];
  if (favorite) conditions.push(eq(food.isFavorite, true));

  const tokens = tokenizeFoodQuery(q ?? "");
  for (const token of tokens) {
    const pattern = `%${escapeLikePattern(token)}%`;
    conditions.push(
      sql`(LOWER(${food.name}) LIKE ${pattern} ESCAPE ${"\\"} OR LOWER(COALESCE(${food.brand}, '')) LIKE ${pattern} ESCAPE ${"\\"})`,
    );
  }

  if (tokens.length === 0) {
    return db
      .select()
      .from(food)
      .where(and(...conditions))
      .orderBy(desc(food.isFavorite), asc(food.name));
  }

  const fullQueryLower = (q ?? "").trim().toLowerCase();
  const fullPrefixPattern = `${escapeLikePattern(fullQueryLower)}%`;
  const relevanceExpr = sql<number>`(
    CASE
      WHEN LOWER(TRIM(${food.name})) = ${fullQueryLower} THEN 100
      WHEN LOWER(${food.name}) LIKE ${fullPrefixPattern} ESCAPE ${"\\"}
        OR LOWER(COALESCE(${food.brand}, '')) LIKE ${fullPrefixPattern} ESCAPE ${"\\"} THEN 60
      ELSE 0
    END
    - CHAR_LENGTH(${food.name})
  )`;

  return db
    .select()
    .from(food)
    .where(and(...conditions))
    .orderBy(
      desc(food.isFavorite),
      desc(relevanceExpr),
      asc(sql`CHAR_LENGTH(${food.name})`),
      asc(food.name),
    );
}

export async function listFavorites(userId: string) {
  return db
    .select()
    .from(food)
    .where(and(eq(food.userId, userId), eq(food.isFavorite, true)))
    .orderBy(asc(food.name))
    .limit(30);
}

/** 最近吃过的个人食物：按最近一次记录时间倒序去重。 */
export async function listRecentFoods(userId: string, limit = 12) {
  const recent = db
    .select({ foodId: mealEntry.foodId, lastAt: max(mealEntry.createdAt).as("last_at") })
    .from(mealEntry)
    .where(eq(mealEntry.userId, userId))
    .groupBy(mealEntry.foodId)
    .as("recent");
  const rows = await db
    .select({ food })
    .from(recent)
    .innerJoin(food, and(eq(recent.foodId, food.id), eq(food.userId, userId)))
    .orderBy(desc(recent.lastAt), asc(food.id))
    .limit(limit);
  return rows.map((row) => row.food);
}

/** 在当前用户个人食物库中按规范化「名称 + 品牌」精确查重，供拍配料表提示更新已有食物。 */
export async function findExistingFoodByNameAndBrand(
  userId: string,
  name: string,
  brand?: string | null,
): Promise<string | null> {
  const cleanName = name.trim().toLowerCase();
  if (!cleanName) return null;
  const cleanBrand = (brand ?? "").trim().toLowerCase();

  const [exactMatch] = await db
    .select({ id: food.id })
    .from(food)
    .where(
      and(
        eq(food.userId, userId),
        sql`LOWER(TRIM(${food.name})) = ${cleanName}`,
        sql`LOWER(TRIM(COALESCE(${food.brand}, ''))) = ${cleanBrand}`,
      ),
    )
    .orderBy(desc(food.isFavorite), desc(food.updatedAt))
    .limit(1);

  return exactMatch?.id ?? null;
}

export async function createFood(
  userId: string,
  input: z.infer<typeof foodInputSchema>,
): Promise<Food> {
  const cleanName = input.name.trim();
  const cleanBrand = normalizeOptionalText(input.brand);
  const cleanServingUnit = normalizeOptionalText(input.servingUnit);
  const cleanIngredients = normalizeOptionalText(input.ingredients);
  const cleanBarcode = normalizeOptionalText(input.barcode?.replace(/\s+/g, ""));

  return db.transaction(async (tx) => {
    // 1. 防弱网连点重复建库：同名 + 同品牌 + 四大宏量完全一致时直接幂等返回已有条目
    const [duplicate] = await tx
      .select()
      .from(food)
      .where(
        and(
          eq(food.userId, userId),
          sql`LOWER(TRIM(${food.name})) = ${cleanName.toLowerCase()}`,
          sql`LOWER(TRIM(COALESCE(${food.brand}, ''))) = ${(cleanBrand ?? "").toLowerCase()}`,
          sql`ABS(${food.calories} - ${input.calories}) < 0.05`,
          sql`ABS(${food.protein} - ${input.protein}) < 0.05`,
          sql`ABS(${food.carbs} - ${input.carbs}) < 0.05`,
          sql`ABS(${food.fat} - ${input.fat}) < 0.05`,
        ),
      )
      .orderBy(desc(food.isFavorite), asc(food.createdAt))
      .limit(1);

    if (duplicate) {
      // 若已有记录缺少新传入的静默扩展列（如补拍了配料表补充钠/条码/量词），顺手无损补齐
      const enrichPatch: Partial<typeof food.$inferInsert> = {};
      if (duplicate.servingGrams == null && input.servingGrams != null) {
        enrichPatch.servingGrams = input.servingGrams;
      }
      if (duplicate.servingUnit == null && cleanServingUnit != null) {
        enrichPatch.servingUnit = cleanServingUnit;
      }
      if (duplicate.sodiumMg == null && input.sodiumMg != null) {
        enrichPatch.sodiumMg = input.sodiumMg;
      }
      if (duplicate.dietaryFiber == null && input.dietaryFiber != null) {
        enrichPatch.dietaryFiber = input.dietaryFiber;
      }
      if (duplicate.sugar == null && input.sugar != null) {
        enrichPatch.sugar = input.sugar;
      }
      if (duplicate.ingredients == null && cleanIngredients != null) {
        enrichPatch.ingredients = cleanIngredients;
      }
      if (duplicate.barcode == null && cleanBarcode != null) {
        enrichPatch.barcode = cleanBarcode;
      }

      if (Object.keys(enrichPatch).length > 0) {
        await tx
          .update(food)
          .set({ ...enrichPatch, updatedAt: new Date() })
          .where(and(eq(food.id, duplicate.id), eq(food.userId, userId)));
        const [refreshed] = await tx
          .select()
          .from(food)
          .where(and(eq(food.id, duplicate.id), eq(food.userId, userId)));
        return refreshed ?? duplicate;
      }
      return duplicate;
    }

    // 2. 插入个人食物库
    const [{ id }] = await tx
      .insert(food)
      .values({
        userId,
        name: cleanName,
        brand: cleanBrand,
        calories: input.calories,
        protein: input.protein,
        carbs: input.carbs,
        fat: input.fat,
        servingGrams: input.servingGrams ?? null,
        servingUnit: cleanServingUnit,
        sodiumMg: input.sodiumMg ?? null,
        dietaryFiber: input.dietaryFiber ?? null,
        sugar: input.sugar ?? null,
        ingredients: cleanIngredients,
        barcode: cleanBarcode,
      })
      .$returningId();

    // 3. 若包含明确品牌或条形码，脱敏投递至众包候选池（不记 userId，且绝不覆盖已 approved/rejected 项）
    const dedupeKey = buildFoodSubmissionDedupeKey({
      name: cleanName,
      brand: cleanBrand,
      barcode: cleanBarcode,
    });
    if (dedupeKey) {
      const captureSource = input.captureSource ?? "manual";
      const upgradeCondition =
        captureSource === "nutrition_table"
          ? sql`${foodSubmission.status} = 'pending' AND ${foodSubmission.captureSource} != 'nutrition_table'`
          : sql`FALSE`;

      await tx
        .insert(foodSubmission)
        .values({
          id: randomUUID(),
          dedupeKey,
          name: cleanName,
          brand: cleanBrand,
          barcode: cleanBarcode,
          calories: input.calories,
          protein: input.protein,
          carbs: input.carbs,
          fat: input.fat,
          sodiumMg: input.sodiumMg ?? null,
          dietaryFiber: input.dietaryFiber ?? null,
          sugar: input.sugar ?? null,
          servingGrams: input.servingGrams ?? null,
          servingUnit: cleanServingUnit,
          ingredients: cleanIngredients,
          captureSource,
          submitCount: 1,
          status: "pending",
        })
        .onDuplicateKeyUpdate({
          set: {
            submitCount: sql`IF(${foodSubmission.status} = 'pending', ${foodSubmission.submitCount} + 1, ${foodSubmission.submitCount})`,
            calories: sql`IF(${upgradeCondition}, ${input.calories}, ${foodSubmission.calories})`,
            protein: sql`IF(${upgradeCondition}, ${input.protein}, ${foodSubmission.protein})`,
            carbs: sql`IF(${upgradeCondition}, ${input.carbs}, ${foodSubmission.carbs})`,
            fat: sql`IF(${upgradeCondition}, ${input.fat}, ${foodSubmission.fat})`,
            sodiumMg: sql`IF(${foodSubmission.status} = 'pending' AND ${foodSubmission.sodiumMg} IS NULL, ${input.sodiumMg ?? null}, ${foodSubmission.sodiumMg})`,
            dietaryFiber: sql`IF(${foodSubmission.status} = 'pending' AND ${foodSubmission.dietaryFiber} IS NULL, ${input.dietaryFiber ?? null}, ${foodSubmission.dietaryFiber})`,
            sugar: sql`IF(${foodSubmission.status} = 'pending' AND ${foodSubmission.sugar} IS NULL, ${input.sugar ?? null}, ${foodSubmission.sugar})`,
            servingGrams: sql`IF(${foodSubmission.status} = 'pending' AND ${foodSubmission.servingGrams} IS NULL, ${input.servingGrams ?? null}, ${foodSubmission.servingGrams})`,
            servingUnit: sql`IF(${foodSubmission.status} = 'pending' AND ${foodSubmission.servingUnit} IS NULL, ${cleanServingUnit}, ${foodSubmission.servingUnit})`,
            ingredients: sql`IF(${foodSubmission.status} = 'pending' AND ${foodSubmission.ingredients} IS NULL, ${cleanIngredients}, ${foodSubmission.ingredients})`,
            captureSource: sql`IF(${upgradeCondition}, 'nutrition_table', ${foodSubmission.captureSource})`,
            updatedAt: sql`IF(${foodSubmission.status} = 'pending', CURRENT_TIMESTAMP(3), ${foodSubmission.updatedAt})`,
          },
        });
    }

    const [row] = await tx
      .select()
      .from(food)
      .where(and(eq(food.id, id), eq(food.userId, userId)));
    return row!;
  });
}

export async function updateFood(
  userId: string,
  id: string,
  patch: z.infer<typeof foodPatchSchema>,
) {
  const { captureSource: _ignoredCaptureSource, ...rest } = patch;
  void _ignoredCaptureSource;
  const normalizedSet: Record<string, unknown> = { ...rest, updatedAt: new Date() };
  if ("brand" in rest) normalizedSet.brand = normalizeOptionalText(rest.brand);
  if ("servingUnit" in rest) normalizedSet.servingUnit = normalizeOptionalText(rest.servingUnit);
  if ("ingredients" in rest) normalizedSet.ingredients = normalizeOptionalText(rest.ingredients);
  if ("barcode" in rest) {
    normalizedSet.barcode = normalizeOptionalText(rest.barcode?.replace(/\s+/g, ""));
  }

  return db.transaction(async (tx) => {
    await tx
      .update(food)
      .set(normalizedSet)
      .where(and(eq(food.id, id), eq(food.userId, userId)));
    const [row] = await tx
      .select()
      .from(food)
      .where(and(eq(food.id, id), eq(food.userId, userId)));
    return row ?? null;
  });
}

export async function deleteFood(userId: string, id: string) {
  const [result] = await db
    .delete(food)
    .where(and(eq(food.id, id), eq(food.userId, userId)));
  return result.affectedRows > 0;
}

/**
 * 搜索公共食物参考库（《中国食物成分表》1677 种 + 精选 + 社区已审核食品）。
 * 支持空格多词（最多 4 词 AND）匹配 name + aliases，并按多级相关性权重排序。
 */
export async function searchFoodReference(q: string, limit = 20): Promise<FoodReferenceRow[]> {
  const tokens = tokenizeFoodQuery(q);
  if (tokens.length === 0) return [];

  const safeLimit = Math.max(1, Math.min(50, Math.trunc(limit)));
  const conditions = tokens.map((token) => {
    const pattern = `%${escapeLikePattern(token)}%`;
    return sql`(LOWER(${foodReference.name}) LIKE ${pattern} ESCAPE ${"\\"} OR LOWER(COALESCE(${foodReference.aliases}, '')) LIKE ${pattern} ESCAPE ${"\\"})`;
  });

  const fullQueryLower = q.trim().toLowerCase();
  const fullPrefixPattern = `${escapeLikePattern(fullQueryLower)}%`;
  const normalizedAliasesExpr = sql`REPLACE(REPLACE(REPLACE(LOWER(COALESCE(${foodReference.aliases}, '')), '，', ','), '、', ','), '；', ',')`;

  const relevanceExpr = sql<number>`(
    CASE WHEN LOWER(TRIM(${foodReference.name})) = ${fullQueryLower} THEN 100 ELSE 0 END
    + CASE WHEN FIND_IN_SET(${fullQueryLower}, ${normalizedAliasesExpr}) > 0 THEN 85 ELSE 0 END
    + CASE WHEN LOWER(${foodReference.name}) LIKE ${fullPrefixPattern} ESCAPE ${"\\"} THEN 60 ELSE 0 END
    + CASE WHEN LOWER(COALESCE(${foodReference.aliases}, '')) LIKE ${fullPrefixPattern} ESCAPE ${"\\"} THEN 35 ELSE 0 END
    + COALESCE(${foodReference.searchBoost}, 0)
    - CHAR_LENGTH(${foodReference.name})
  )`;

  return db
    .select()
    .from(foodReference)
    .where(and(...conditions))
    .orderBy(
      desc(relevanceExpr),
      asc(sql`CHAR_LENGTH(${foodReference.name})`),
      asc(foodReference.name),
    )
    .limit(safeLimit);
}

/* ==================== Admin 众包食物审核服务 ==================== */

export const adminListSubmissionsQuerySchema = z.object({
  status: z.enum(["all", ...foodSubmissionStatuses]).optional().default("pending"),
  sort: z.enum(["popular", "recent"]).optional().default("popular"),
  q: z.string().trim().max(120).optional().default(""),
  page: z.coerce.number().int().min(1).max(10_000).optional().default(1),
  pageSize: z.coerce.number().int().min(1).max(100).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});

const FOOD_CODE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{1,31}$/;

export class FoodSubmissionReviewError extends Error {
  constructor(
    message: string,
    public readonly code: string,
    public readonly httpStatus: number = 400,
  ) {
    super(message);
    this.name = "FoodSubmissionReviewError";
  }
}

export const adminApproveSubmissionSchema = z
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
    name: z.string().trim().min(1).max(100).optional(),
    brand: z.string().trim().max(100).optional().nullable(),
    aliases: z.string().trim().max(255).optional().nullable(),
    category: z.string().trim().max(100).optional().nullable(),
    calories: z.number().min(0).max(2000).optional(),
    protein: z.number().min(0).max(200).optional(),
    carbs: z.number().min(0).max(200).optional(),
    fat: z.number().min(0).max(200).optional(),
    servingGrams: z.number().min(1).max(5000).optional().nullable(),
    servingUnit: z.string().trim().max(16).optional().nullable(),
    sodiumMg: z.number().min(0).max(100000).optional().nullable(),
    dietaryFiber: z.number().min(0).max(100).optional().nullable(),
    sugar: z.number().min(0).max(200).optional().nullable(),
    barcode: z.string().trim().max(32).optional().nullable(),
    searchBoost: z.number().int().min(-100).max(200).optional(),
    reviewNote: z.string().trim().max(255).optional().nullable(),
  })
  .refine(
    (data) =>
      !(
        typeof data.servingUnit === "string" &&
        data.servingUnit.trim().length > 0 &&
        data.servingGrams === null
      ),
    {
      message: "填写单份量词时必须同时填写单份克数（1-5000g）",
      path: ["servingGrams"],
    },
  );

export const adminRejectSubmissionSchema = z.object({
  reviewNote: z.string().trim().max(255).optional().nullable(),
});

export type AdminFoodSubmissionsPage = {
  submissions: FoodSubmissionRow[];
  total: number;
  page: number;
  pageSize: number;
  counts: {
    pending: number;
    approved: number;
    rejected: number;
  };
};

export async function listFoodSubmissionsPage(
  query: z.infer<typeof adminListSubmissionsQuerySchema>,
): Promise<AdminFoodSubmissionsPage> {
  const effectivePageSize = query.pageSize ?? query.limit ?? 50;
  const offset = (query.page - 1) * effectivePageSize;
  const orderClauses =
    query.sort === "popular"
      ? [desc(foodSubmission.submitCount), desc(foodSubmission.updatedAt)]
      : [desc(foodSubmission.updatedAt), desc(foodSubmission.submitCount)];

  const conditions: SQL[] = [];
  if (query.status !== "all") {
    conditions.push(eq(foodSubmission.status, query.status));
  }
  if (query.q) {
    const pattern = `%${escapeLikePattern(query.q.toLowerCase())}%`;
    conditions.push(
      sql`(
        LOWER(${foodSubmission.name}) LIKE ${pattern} ESCAPE ${"\\"}
        OR LOWER(COALESCE(${foodSubmission.brand}, '')) LIKE ${pattern} ESCAPE ${"\\"}
        OR LOWER(COALESCE(${foodSubmission.barcode}, '')) LIKE ${pattern} ESCAPE ${"\\"}
        OR LOWER(${foodSubmission.dedupeKey}) LIKE ${pattern} ESCAPE ${"\\"}
      )`,
    );
  }
  const whereExpr = conditions.length > 0 ? and(...conditions) : undefined;

  const [countRows, statusRows, submissions] = await Promise.all([
    db.select({ total: count() }).from(foodSubmission).where(whereExpr),
    db
      .select({
        status: foodSubmission.status,
        total: count(),
      })
      .from(foodSubmission)
      .groupBy(foodSubmission.status),
    db
      .select()
      .from(foodSubmission)
      .where(whereExpr)
      .orderBy(...orderClauses)
      .limit(effectivePageSize)
      .offset(offset),
  ]);

  const counts = { pending: 0, approved: 0, rejected: 0 };
  for (const row of statusRows) {
    if (row.status === "pending") counts.pending = Number(row.total);
    else if (row.status === "approved") counts.approved = Number(row.total);
    else if (row.status === "rejected") counts.rejected = Number(row.total);
  }

  return {
    submissions,
    total: Number(countRows[0]?.total ?? 0),
    page: query.page,
    pageSize: effectivePageSize,
    counts,
  };
}

export async function listFoodSubmissions(
  query: z.infer<typeof adminListSubmissionsQuerySchema>,
): Promise<FoodSubmissionRow[]> {
  const result = await listFoodSubmissionsPage(query);
  return result.submissions;
}

/** 管理员审核通过：微调后发布入公共 bodytrace_food_reference（source = 'community'）。 */
export async function approveFoodSubmission(
  submissionId: string,
  overrides: z.infer<typeof adminApproveSubmissionSchema>,
): Promise<{ submission: FoodSubmissionRow; referenceFood: FoodReferenceRow } | null> {
  return db.transaction(async (tx) => {
    const [sub] = await tx
      .select()
      .from(foodSubmission)
      .where(eq(foodSubmission.id, submissionId))
      .for("update");
    if (!sub) return null;

    const foodCode =
      overrides.foodCode?.trim() ||
      sub.publishedFoodCode ||
      `COMM_${sub.id.replace(/-/g, "").slice(0, 12).toUpperCase()}`;

    const [existingByTargetCode] = await tx
      .select()
      .from(foodReference)
      .where(eq(foodReference.foodCode, foodCode))
      .for("update");

    if (existingByTargetCode && existingByTargetCode.foodCode !== sub.publishedFoodCode) {
      throw new FoodSubmissionReviewError(
        `参考库编码 ${foodCode} 已存在（来源：${existingByTargetCode.source}），请更换编码以免覆盖既有条目`,
        "FOOD_CODE_EXISTS",
        409,
      );
    }

    const [existingPublished] =
      sub.publishedFoodCode && sub.publishedFoodCode !== foodCode
        ? await tx
            .select()
            .from(foodReference)
            .where(eq(foodReference.foodCode, sub.publishedFoodCode))
            .for("update")
        : [existingByTargetCode];

    const finalBrand =
      overrides.brand !== undefined ? normalizeOptionalText(overrides.brand) : sub.brand;
    const rawName = (overrides.name ?? existingPublished?.name ?? sub.name).trim();
    const displayName =
      finalBrand && !rawName.toLowerCase().includes(finalBrand.toLowerCase())
        ? `${finalBrand} ${rawName}`.slice(0, 255)
        : rawName.slice(0, 255);

    const resolvedServingGrams =
      overrides.servingGrams !== undefined
        ? overrides.servingGrams
        : existingPublished
          ? existingPublished.servingGrams
          : sub.servingGrams;
    const candidateServingUnit =
      overrides.servingUnit !== undefined
        ? normalizeOptionalText(overrides.servingUnit)
        : existingPublished
          ? existingPublished.servingUnit
          : normalizeOptionalText(sub.servingUnit);

    if (
      candidateServingUnit !== null &&
      resolvedServingGrams === null &&
      (overrides.servingUnit !== undefined || overrides.servingGrams !== undefined)
    ) {
      throw new FoodSubmissionReviewError(
        "填写单份量词时必须同时填写单份克数（1-5000g）",
        "INVALID_SERVING_UNIT",
        400,
      );
    }

    const refValues = {
      foodCode,
      name: displayName,
      aliases:
        overrides.aliases !== undefined
          ? normalizeOptionalText(overrides.aliases)
          : existingPublished
            ? existingPublished.aliases
            : finalBrand
              ? rawName
              : null,
      category:
        overrides.category !== undefined
          ? (normalizeOptionalText(overrides.category) ?? "包装食品（社区精选）")
          : (existingPublished?.category ?? "包装食品（社区精选）"),
      calories: overrides.calories ?? existingPublished?.calories ?? sub.calories,
      protein: overrides.protein ?? existingPublished?.protein ?? sub.protein,
      carbs: overrides.carbs ?? existingPublished?.carbs ?? sub.carbs,
      fat: overrides.fat ?? existingPublished?.fat ?? sub.fat,
      dietaryFiber:
        overrides.dietaryFiber !== undefined
          ? overrides.dietaryFiber
          : existingPublished
            ? existingPublished.dietaryFiber
            : sub.dietaryFiber,
      sodiumMg:
        overrides.sodiumMg !== undefined
          ? overrides.sodiumMg
          : existingPublished
            ? existingPublished.sodiumMg
            : sub.sodiumMg,
      sugar:
        overrides.sugar !== undefined
          ? overrides.sugar
          : existingPublished
            ? existingPublished.sugar
            : sub.sugar,
      servingGrams: resolvedServingGrams,
      servingUnit: resolvedServingGrams !== null ? candidateServingUnit : null,
      barcode:
        overrides.barcode !== undefined
          ? normalizeOptionalText(overrides.barcode?.replace(/\s+/g, ""))
          : existingPublished
            ? existingPublished.barcode
            : sub.barcode,
      source: existingPublished?.source ?? ("community" as const),
      searchBoost: overrides.searchBoost ?? existingPublished?.searchBoost ?? 10,
    };

    if (existingPublished) {
      await tx
        .update(foodReference)
        .set(refValues)
        .where(eq(foodReference.id, existingPublished.id));
    } else {
      await tx.insert(foodReference).values(refValues);
    }

    const now = new Date();
    await tx
      .update(foodSubmission)
      .set({
        status: "approved",
        publishedFoodCode: foodCode,
        reviewedAt: now,
        reviewNote: normalizeOptionalText(overrides.reviewNote),
        updatedAt: now,
      })
      .where(eq(foodSubmission.id, submissionId));

    const [updatedSub] = await tx
      .select()
      .from(foodSubmission)
      .where(eq(foodSubmission.id, submissionId));
    const [publishedRef] = await tx
      .select()
      .from(foodReference)
      .where(eq(foodReference.foodCode, foodCode));

    return {
      submission: updatedSub!,
      referenceFood: publishedRef!,
    };
  });
}

/** 管理员驳回：标记 rejected 并保留 dedupeKey 防止后续同款脏数据再次刷入待审队列。 */
export async function rejectFoodSubmission(
  submissionId: string,
  reviewNote?: string | null,
): Promise<FoodSubmissionRow | null> {
  return db.transaction(async (tx) => {
    const [sub] = await tx
      .select()
      .from(foodSubmission)
      .where(eq(foodSubmission.id, submissionId))
      .for("update");
    if (!sub) return null;

    const now = new Date();
    await tx
      .update(foodSubmission)
      .set({
        status: "rejected",
        reviewedAt: now,
        reviewNote: normalizeOptionalText(reviewNote),
        updatedAt: now,
      })
      .where(eq(foodSubmission.id, submissionId));

    const [updated] = await tx
      .select()
      .from(foodSubmission)
      .where(eq(foodSubmission.id, submissionId));
    return updated ?? null;
  });
}
