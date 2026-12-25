import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { z } from "zod";
import * as dates from "../src/lib/date.ts";
import * as nutrition from "../src/lib/nutrition.ts";
import { createFakeAccountDb, loadTs } from "./lib/account-test-db.mjs";

const original = {
  id: randomUUID(), userId: "owner", date: "2025-04-01", mealType: "lunch",
  mealTime: "12:17", createdAt: "2025-04-01T04:17:06.921Z",
  foodId: randomUUID(), referenceCode: null, name: "原始记录",
  grams: 1, calories: 1.2, protein: 0.2, carbs: 0, fat: 0,
  nutritionBasis: { grams: 100, calories: 118, protein: 24.6, carbs: 0.6, fat: 1.9 },
};
const move = { expectedMealType: "lunch", mealType: "dinner" };

// 运行实际 PATCH 路由和事务服务，内存表故意不提供食物库，防止移动时回查当前配方。
function fixture(record = original) {
  const { db, store, schema, drizzleStubs } = createFakeAccountDb({
    users: [{ id: "owner" }, { id: "other" }],
  });
  store.mealEntry = [structuredClone(record)];
  const columns = Object.fromEntries(Object.keys(record).map(key => [key, key]));
  const shared = { zod: { z }, "@/lib/date": dates, "@/lib/nutrition": nutrition };
  const meals = loadTs("../src/services/meals.ts", {
    ...shared,
    "node:crypto": { randomUUID },
    "drizzle-orm": { ...drizzleStubs, getTableColumns: () => columns },
    "@/db": { db },
    "@/db/schema": { ...schema, mealEntry: { __table: "mealEntry", ...columns } },
    "@/lib/meal-reuse": {},
    "./goals": {},
    "./meal-photos": {},
    "./meal-slot": loadTs("../src/services/meal-slot.ts", shared),
  });
  const refreshes = [];
  let currentUser;
  const auth = loadTs("../src/lib/api-auth.ts", {
    react: { cache: callback => callback },
    "next/headers": { headers: async () => new Headers() },
    "@/lib/auth": { auth: { api: { getSession: async () => currentUser ? { user: { id: currentUser } } : null } } },
  });
  const { PATCH } = loadTs("../src/app/api/v1/meals/[id]/route.ts", {
    zod: { z },
    "@/lib/api-auth": auth,
    "@/services/meals": meals,
    "@/services/buddy": { notifyBuddyWidgetRefresh: async (...args) => refreshes.push(args) },
  });
  function patch(body, userId = "owner", id = record.id) {
    currentUser = userId;
    const request = new Request("https://example.invalid/api/v1/meals/" + id, {
      method: "PATCH", body: JSON.stringify(body),
    });
    return PATCH(request, { params: Promise.resolve({ id }) });
  }
  return { patch, store, refreshes };
}

test("移动只改所属餐次，重试同一目标成功，过期请求不能覆盖其他设备的移动", async () => {
  for (const record of [
    original,
    { ...original, foodId: null, referenceCode: "REF-01" },
    { ...original, foodId: null, nutritionBasis: null, mealTime: null },
  ]) {
    const { patch, store, refreshes } = fixture(record);
    const expected = { ...record, mealType: "dinner" };
    const entry = { ...expected };
    delete entry.nutritionBasis;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await patch(move);
      assert.equal(result.status, 200);
      assert.deepEqual(await result.json(), { entry });
      assert.deepEqual(store.mealEntry, [expected]);
    }
    assert.deepEqual(refreshes[0], ["owner", original.date]);
    const count = refreshes.length;
    assert.equal((await patch({ ...move, mealType: "snack" })).status, 409);
    assert.equal(refreshes.length, count);
    assert.deepEqual(store.mealEntry, [expected]);
  }
});

test("移动后仍按原营养基准改克数，不能从已舍入的 1g 记录反推", async () => {
  const { patch, store } = fixture();
  assert.equal((await patch(move)).status, 200);
  const result = await patch({ grams: 100 });
  assert.equal(result.status, 200);
  const { nutritionBasis, ...entry } = original;
  const expected = { ...entry, ...nutritionBasis, mealType: "dinner" };
  assert.deepEqual(await result.json(), { entry: expected });
  assert.deepEqual(store.mealEntry, [{ ...expected, nutritionBasis }]);
});

test("移动与改克数严格互斥，非法参数、无权操作及未来记录均不写入或触发刷新", async () => {
  const { patch, store, refreshes } = fixture();
  for (const body of [
    {}, { mealType: "snack" }, { expectedMealType: "lunch" },
    { ...move, mealType: "brunch" }, { ...move, expectedMealType: "brunch" },
    { ...move, grams: 100 }, { ...move, date: "2025-04-02" }, { ...move, mealTime: "18:00" },
    { ...move, calories: 999 }, { ...move, userId: "other" },
    { grams: 0 }, { grams: 5001 }, { grams: 100, mealType: "snack" },
  ]) assert.equal((await patch(body)).status, 400, JSON.stringify(body));
  assert.equal((await patch(move, "owner", "invalid")).status, 400);
  assert.equal((await patch(move, null)).status, 401);
  assert.equal((await patch(move, "other")).status, 404);
  assert.equal((await patch(move, "owner", randomUUID())).status, 404);
  assert.deepEqual(store.mealEntry, [original]);
  assert.deepEqual(refreshes, []);

  const future = { ...original, date: "9999-01-01" };
  const app = fixture(future);
  assert.equal((await app.patch(move)).status, 400);
  assert.deepEqual(app.store.mealEntry, [future]);
  assert.deepEqual(app.refreshes, []);
});
