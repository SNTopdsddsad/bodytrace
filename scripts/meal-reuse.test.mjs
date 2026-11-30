import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { require as requireTs } from "tsx/cjs/api";

const {
  filterReusableMeals,
  findLatestSameMeal,
  formatQuickReuseTitle,
  formatRelativeMealDate,
  groupRecentMealEntries,
  mealCopySchema,
  summarizeMealItems,
} = requireTs("../src/lib/meal-reuse.ts", import.meta.url);

test("按日期倒序、同日按早午晚加餐正序分组，保留餐内顺序并精确汇总", () => {
  const rows = [
    {
      id: "e1",
      date: "2026-12-31",
      mealType: "dinner",
      foodId: "f1",
      name: "牛肉",
      grams: 150,
      calories: 210.15,
      protein: 31.24,
      carbs: 0,
      fat: 8.44,
    },
    {
      id: "e2",
      date: "2027-01-01",
      mealType: "lunch",
      foodId: null,
      name: "牛肉面（AI 估算）",
      grams: 450,
      calories: 522,
      protein: 22.5,
      carbs: 73.8,
      fat: 14.4,
    },
    {
      id: "e3",
      date: "2027-01-01",
      mealType: "breakfast",
      foodId: "f2",
      name: "鸡蛋",
      grams: 100,
      calories: 156,
      protein: 12.8,
      carbs: 2.4,
      fat: 11.1,
    },
    {
      id: "e4",
      date: "2027-01-01",
      mealType: "breakfast",
      foodId: "f3",
      name: "燕麦",
      grams: 50,
      calories: 188.55,
      protein: 6.45,
      carbs: 33.15,
      fat: 3.35,
    },
  ];

  const grouped = groupRecentMealEntries(rows);
  assert.deepEqual(
    grouped.map((g) => `${g.date}:${g.mealType}`),
    ["2027-01-01:breakfast", "2027-01-01:lunch", "2026-12-31:dinner"],
  );
  assert.deepEqual(
    grouped[0].items.map((item) => item.id),
    ["e3", "e4"],
  );
  assert.equal(grouped[0].itemCount, 2);
  assert.deepEqual(grouped[0].totals, {
    calories: 344.6,
    protein: 19.3,
    carbs: 35.6,
    fat: 14.5,
  });

  const excluded = groupRecentMealEntries(rows, {
    excludeSlot: { date: "2027-01-01", mealType: "breakfast" },
  });
  assert.deepEqual(
    excluded.map((g) => `${g.date}:${g.mealType}`),
    ["2027-01-01:lunch", "2026-12-31:dinner"],
  );
});

test("查找最近一次同餐次与同餐/全餐筛选：排除目标餐次自身，全餐包含当天其他餐次", () => {
  const meals = groupRecentMealEntries([
    {
      id: "1",
      date: "2026-11-29",
      mealType: "breakfast",
      foodId: "f1",
      name: "今日早餐鸡蛋",
      grams: 100,
      calories: 156,
      protein: 12.8,
      carbs: 2.4,
      fat: 11.1,
    },
    {
      id: "2",
      date: "2026-11-29",
      mealType: "lunch",
      foodId: "f2",
      name: "今日午餐鸡胸",
      grams: 200,
      calories: 236,
      protein: 49.2,
      carbs: 1.2,
      fat: 3.8,
    },
    {
      id: "3",
      date: "2026-11-27",
      mealType: "breakfast",
      foodId: "f1",
      name: "前天早餐鸡蛋",
      grams: 120,
      calories: 187.2,
      protein: 15.4,
      carbs: 2.9,
      fat: 13.3,
    },
    {
      id: "4",
      date: "2026-11-26",
      mealType: "dinner",
      foodId: "f3",
      name: "大前天晚餐牛肉",
      grams: 180,
      calories: 250,
      protein: 36,
      carbs: 0,
      fat: 10,
    },
  ]);

  const latestBreakfast = findLatestSameMeal(meals, "2026-11-29", "breakfast");
  assert.equal(latestBreakfast?.date, "2026-11-27");
  assert.equal(findLatestSameMeal(meals, "2026-11-29", "snack"), null);

  const sameForDinner = filterReusableMeals(meals, "2026-11-29", "dinner", "same");
  assert.deepEqual(
    sameForDinner.map((m) => `${m.date}:${m.mealType}`),
    ["2026-11-26:dinner"],
  );

  const allForDinner = filterReusableMeals(meals, "2026-11-29", "dinner", "all");
  assert.deepEqual(
    allForDinner.map((m) => `${m.date}:${m.mealType}`),
    ["2026-11-29:breakfast", "2026-11-29:lunch", "2026-11-27:breakfast", "2026-11-26:dinner"],
  );

  const allForBreakfast = filterReusableMeals(meals, "2026-11-29", "breakfast", "all");
  assert.deepEqual(
    allForBreakfast.map((m) => `${m.date}:${m.mealType}`),
    ["2026-11-29:lunch", "2026-11-27:breakfast", "2026-11-26:dinner"],
  );
});

test("相对日期与快捷标题覆盖跨年边界，且只相对真实今天输出昨天/前天", () => {
  assert.equal(formatRelativeMealDate("2026-01-01", "2026-01-01"), "今天");
  assert.equal(formatRelativeMealDate("2025-12-31", "2026-01-01"), "昨天");
  assert.equal(formatRelativeMealDate("2025-12-30", "2026-01-01"), "前天");
  assert.equal(formatRelativeMealDate("2025-12-29", "2026-01-01"), "12月29日 周一");

  assert.equal(
    formatQuickReuseTitle({ date: "2025-12-31", mealType: "breakfast" }, "2026-01-01"),
    "复用昨天早餐",
  );
  assert.equal(
    formatQuickReuseTitle({ date: "2025-12-30", mealType: "lunch" }, "2026-01-01"),
    "复用前天午餐",
  );
  assert.equal(
    formatQuickReuseTitle({ date: "2025-12-25", mealType: "dinner" }, "2026-01-01"),
    "复用 12月25日 晚餐",
  );
});

test("食物摘要截断与空列表处理", () => {
  assert.equal(summarizeMealItems([]), "");
  assert.equal(
    summarizeMealItems([
      { name: "鸡蛋", grams: 100 },
      { name: "燕麦", grams: 50 },
    ]),
    "鸡蛋 100g · 燕麦 50g",
  );
  assert.equal(
    summarizeMealItems([
      { name: "鸡蛋", grams: 100 },
      { name: "燕麦", grams: 50 },
      { name: "牛奶", grams: 250 },
      { name: "蓝莓", grams: 60 },
    ]),
    "鸡蛋 100g · 燕麦 50g · 牛奶 250g 等 4 项",
  );
});

test("mealCopySchema 拒绝未来日期、非法日历日期、自复制、非法 UUID 与多余字段", (t) => {
  const originalTimeZone = process.env.APP_TIMEZONE;
  t.after(() => {
    if (originalTimeZone === undefined) delete process.env.APP_TIMEZONE;
    else process.env.APP_TIMEZONE = originalTimeZone;
    t.mock.timers.reset();
  });
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-11-29T04:00:00Z") });
  process.env.APP_TIMEZONE = "Asia/Shanghai";

  const basePayload = {
    requestId: randomUUID(),
    date: "2026-11-29",
    mealType: "breakfast",
    sourceDate: "2026-11-28",
    sourceMealType: "breakfast",
  };

  assert.equal(mealCopySchema.safeParse(basePayload).success, true);
  assert.equal(
    mealCopySchema.safeParse({
      ...basePayload,
      date: "2026-11-29",
      mealType: "dinner",
      sourceDate: "2026-11-29",
      sourceMealType: "lunch",
    }).success,
    true,
  );
  assert.equal(
    mealCopySchema.safeParse({ ...basePayload, date: "2026-11-30" }).success,
    false,
  );
  assert.equal(
    mealCopySchema.safeParse({ ...basePayload, sourceDate: "2026-02-30" }).success,
    false,
  );
  assert.equal(
    mealCopySchema.safeParse({
      ...basePayload,
      sourceDate: "2026-11-29",
      sourceMealType: "breakfast",
    }).success,
    false,
  );
  assert.equal(
    mealCopySchema.safeParse({ ...basePayload, requestId: "not-a-uuid" }).success,
    false,
  );
  assert.equal(
    mealCopySchema.safeParse({ ...basePayload, extra: "nope" }).success,
    false,
  );
});
