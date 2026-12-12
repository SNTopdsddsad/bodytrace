import { z } from "zod";
import { formatDateCn, isValidDateStr, MEAL_TIME_PATTERN, shiftDate, todayStr } from "./date";
import {
  MEAL_LABELS,
  MEAL_ORDER,
  ZERO_MACRO,
  addMacro,
  round1,
  type MacroLike,
  type MealType,
} from "./nutrition";

export const RECENT_MEALS_DEFAULT_DAYS = 14;
export const RECENT_MEALS_MAX_DAYS = 30;

/** 整餐复用入参校验：以 requestId 幂等，拒绝未来日期、多余字段与自复制。 */
export const mealCopySchema = z
  .object({
    requestId: z.string().uuid(),
    date: z
      .string()
      .refine(isValidDateStr, "日期格式应为 YYYY-MM-DD")
      .refine((date) => date <= todayStr(), "不能记录未来日期"),
    mealType: z.enum(MEAL_ORDER),
    mealTime: z.string().regex(MEAL_TIME_PATTERN).optional(),
    sourceDate: z.string().refine(isValidDateStr, "源日期格式应为 YYYY-MM-DD"),
    sourceMealType: z.enum(MEAL_ORDER),
  })
  .strict()
  .refine(
    (value) => !(value.sourceDate === value.date && value.sourceMealType === value.mealType),
    { message: "不能将同一天同一餐次复制到自己", path: ["sourceMealType"] },
  );

export type RecentMealItem = {
  id: string;
  foodId: string | null;
  name: string;
  grams: number;
  calories: number;
  protein: number;
  carbs: number;
  fat: number;
};

export type RecentMealGroup = {
  date: string;
  mealType: MealType;
  label: string;
  itemCount: number;
  totals: MacroLike;
  items: RecentMealItem[];
};

export type MealReuseFilter = "same" | "all";

type MealRowLike = RecentMealItem & {
  date: string;
  mealType: MealType;
};

const MEAL_RANK: Record<MealType, number> = {
  breakfast: 0,
  lunch: 1,
  dinner: 2,
  snack: 3,
};

/**
 * 将历史饮食记录按 (date, mealType) 分组并汇总营养，
 * 按日期倒序、同日按早/午/晚/加餐顺序排列，组内保持原条目顺序。
 */
export function groupRecentMealEntries(
  rows: MealRowLike[],
  options?: { excludeSlot?: { date: string; mealType: MealType } },
): RecentMealGroup[] {
  const exclude = options?.excludeSlot;
  const groups = new Map<string, RecentMealGroup>();

  for (const row of rows) {
    if (exclude && row.date === exclude.date && row.mealType === exclude.mealType) {
      continue;
    }
    const key = `${row.date}:${row.mealType}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        date: row.date,
        mealType: row.mealType,
        label: MEAL_LABELS[row.mealType],
        itemCount: 0,
        totals: { ...ZERO_MACRO },
        items: [],
      };
      groups.set(key, group);
    }
    group.items.push({
      id: row.id,
      foodId: row.foodId,
      name: row.name,
      grams: row.grams,
      calories: row.calories,
      protein: row.protein,
      carbs: row.carbs,
      fat: row.fat,
    });
    group.itemCount += 1;
    group.totals = addMacro(group.totals, row);
  }

  const list = Array.from(groups.values()).map((group) => ({
    ...group,
    totals: {
      calories: round1(group.totals.calories),
      protein: round1(group.totals.protein),
      carbs: round1(group.totals.carbs),
      fat: round1(group.totals.fat),
    },
  }));

  list.sort((left, right) => {
    if (left.date !== right.date) return right.date.localeCompare(left.date);
    return MEAL_RANK[left.mealType] - MEAL_RANK[right.mealType];
  });

  return list;
}

/** 查找 targetDate 之前最近一次同餐次记录（不含 targetDate 当天）。 */
export function findLatestSameMeal(
  recentMeals: RecentMealGroup[],
  targetDate: string,
  mealType: MealType,
): RecentMealGroup | null {
  for (const meal of recentMeals) {
    if (meal.mealType === mealType && meal.date < targetDate) {
      return meal;
    }
  }
  return null;
}

/**
 * 筛选可复用到 (targetDate, targetMealType) 的历史餐次：
 * - 始终排除目标餐次自身，避免复制自己；
 * - filter="same" 只保留早于 targetDate 的同餐次；
 * - filter="all" 保留窗口内其他所有餐次（含当天其他餐次，如午饭复用到晚饭）。
 */
export function filterReusableMeals(
  recentMeals: RecentMealGroup[],
  targetDate: string,
  targetMealType: MealType,
  filter: MealReuseFilter,
): RecentMealGroup[] {
  return recentMeals.filter((meal) => {
    if (meal.date === targetDate && meal.mealType === targetMealType) return false;
    if (filter === "same") {
      return meal.mealType === targetMealType && meal.date < targetDate;
    }
    return true;
  });
}

/** 仅相对真实的 today 输出“今天/昨天/前天”，其余日期输出完整中文月日与星期。 */
export function formatRelativeMealDate(dateStr: string, today: string): string {
  if (dateStr === today) return "今天";
  if (dateStr === shiftDate(today, -1)) return "昨天";
  if (dateStr === shiftDate(today, -2)) return "前天";
  return formatDateCn(dateStr);
}

/** 紧凑的“M月D日”格式，用于空餐快捷复用标题。 */
function formatShortMonthDay(dateStr: string): string {
  const d = new Date(`${dateStr}T00:00:00Z`);
  return `${d.getUTCMonth() + 1}月${d.getUTCDate()}日`;
}

export function formatQuickReuseTitle(
  source: Pick<RecentMealGroup, "date" | "mealType">,
  today: string,
): string {
  const mealLabel = MEAL_LABELS[source.mealType];
  if (source.date === today) return `复用今天${mealLabel}`;
  if (source.date === shiftDate(today, -1)) return `复用昨天${mealLabel}`;
  if (source.date === shiftDate(today, -2)) return `复用前天${mealLabel}`;
  return `复用 ${formatShortMonthDay(source.date)} ${mealLabel}`;
}

export function summarizeMealItems(
  items: ReadonlyArray<Pick<RecentMealItem, "name" | "grams">>,
  maxNames = 3,
): string {
  if (items.length === 0) return "";
  const shown = items.slice(0, maxNames).map((item) => `${item.name} ${item.grams}g`);
  const suffix = items.length > maxNames ? ` 等 ${items.length} 项` : "";
  return `${shown.join(" · ")}${suffix}`;
}

export function isMealType(value: string): value is MealType {
  return (MEAL_ORDER as readonly string[]).includes(value);
}
