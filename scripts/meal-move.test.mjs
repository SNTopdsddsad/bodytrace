import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import test from "node:test";
import { z } from "zod";
import * as dates from "../src/lib/date.ts";
import * as nutrition from "../src/lib/nutrition.ts";
import { createFakeAccountDb, loadTs } from "./lib/account-test-db.mjs";

const original = {
  id: randomUUID(), userId: "owner", date: "2025-04-01", mealType: "lunch",
  mealTime: "12:17", createdAt: new Date("2025-04-01T04:17:06.921Z"),
  foodId: randomUUID(), referenceCode: null, name: "原始记录",
  grams: 1, calories: 1.2, protein: 0.2, carbs: 0, fat: 0,
  nutritionBasis: { grams: 100, calories: 118, protein: 24.6, carbs: 0.6, fat: 1.9 },
};
const move = { expectedMealType: "lunch", mealType: "dinner" };

// 运行实际 PATCH 路由和事务服务，内存表故意不提供食物库，防止移动或编辑时回查当前配方。
function fixture(record = original) {
  const { db, store, schema, drizzleStubs } = createFakeAccountDb({
    users: [{ id: "owner" }, { id: "other" }],
  });
  store.mealEntry = [structuredClone(record)];
  const columns = Object.fromEntries(Object.keys(record).map(key => [key, key]));
  const shared = { zod: { z }, "@/lib/date": dates, "@/lib/nutrition": nutrition };
  const meals = loadTs("../src/services/meals.ts", {
    ...shared,
    "node:crypto": { createHash, randomUUID },
    "drizzle-orm": drizzleStubs,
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
  async function read() {
    const [entry] = await meals.getDayEntries("owner", record.date);
    assert.match(entry.editVersion, /^[0-9a-f]{64}$/);
    assert.ok(!("nutritionBasis" in entry));
    return JSON.parse(JSON.stringify(entry));
  }
  return { patch, read, store, refreshes };
}

test("移动只改所属餐次，重试同一目标成功，过期请求不能覆盖其他设备的移动", async () => {
  for (const record of [
    original,
    { ...original, foodId: null, referenceCode: "REF-01" },
    { ...original, foodId: null, nutritionBasis: null, mealTime: null },
  ]) {
    const { patch, read, store, refreshes } = fixture(record);
    const before = await read();
    const expected = { ...record, mealType: "dinner" };
    let movedVersion;
    for (let attempt = 0; attempt < 2; attempt++) {
      const result = await patch(move);
      assert.equal(result.status, 200);
      const entry = await read();
      movedVersion ??= entry.editVersion;
      assert.notEqual(movedVersion, before.editVersion);
      assert.deepEqual(entry, { ...before, mealType: "dinner", editVersion: movedVersion });
      assert.deepEqual(await result.json(), { entry });
      assert.deepEqual(store.mealEntry, [expected]);
    }
    assert.deepEqual(refreshes[0], ["owner", original.date]);
    const count = refreshes.length;
    assert.equal((await patch({ expectedVersion: before.editVersion, changes: { name: "旧编辑" } })).status, 409);
    assert.equal((await patch({ ...move, mealType: "snack" })).status, 409);
    assert.equal(refreshes.length, count);
    assert.deepEqual(store.mealEntry, [expected]);
  }
});

test("移动后仍按原营养基准改克数，不能从已舍入的 1g 记录反推", async () => {
  const { patch, read, store } = fixture();
  assert.equal((await patch(move)).status, 200);
  const result = await patch({ grams: 100 });
  assert.equal(result.status, 200);
  const { nutritionBasis, ...entry } = original;
  const expected = { ...entry, ...nutritionBasis, mealType: "dinner" };
  assert.deepEqual(await result.json(), { entry: await read() });
  assert.deepEqual(store.mealEntry, [{ ...expected, nutritionBasis }]);
});

test("只改名保留食物来源、时间与精确营养基准，随后改份量恢复原值", async () => {
  for (const record of [
    original,
    { ...original, foodId: null, referenceCode: "REF-01" },
    { ...original, foodId: null, mealTime: null },
  ]) {
    const { patch, read, store, refreshes } = fixture(record);
    const before = await read();
    assert.deepEqual(before.per100g, { calories: 118, protein: 24.6, carbs: 0.6, fat: 1.9 });
    const renamed = await patch({ expectedVersion: before.editVersion, changes: { name: "  新名称  " } });
    assert.equal(renamed.status, 200);
    const entry = await read();
    assert.notEqual(entry.editVersion, before.editVersion);
    assert.deepEqual(entry, { ...before, name: "新名称", editVersion: entry.editVersion });
    assert.deepEqual(await renamed.json(), { entry });
    assert.deepEqual(store.mealEntry, [{ ...record, name: "新名称" }]);
    assert.deepEqual(refreshes, [["owner", original.date]]);
    assert.equal((await patch({ expectedVersion: before.editVersion, changes: { protein: 0 } })).status, 409);
    assert.deepEqual(await read(), entry);
    assert.equal(refreshes.length, 1);
    const resized = await patch({ expectedVersion: entry.editVersion, changes: { grams: 100 } });
    assert.equal(resized.status, 200);
    const saved = await read();
    assert.notEqual(saved.editVersion, entry.editVersion);
    assert.deepEqual(saved, { ...entry, grams: 100, ...before.per100g, editVersion: saved.editVersion });
    assert.deepEqual(await resized.json(), { entry: saved });
  }
});

test("只改一个营养素即使本份显示值不变也要更新版本，零值有效，混合修改按新份量计算", async () => {
  const { patch, read, store } = fixture();
  const before = await read();
  const changed = await patch({ expectedVersion: before.editVersion, changes: { carbs: 0 } });
  assert.equal(changed.status, 200);
  const entry = await read();
  assert.notEqual(entry.editVersion, before.editVersion);
  assert.deepEqual(entry, { ...before, per100g: { ...before.per100g, carbs: 0 }, editVersion: entry.editVersion });
  assert.deepEqual(await changed.json(), { entry });
  assert.deepEqual(structuredClone(store.mealEntry), [{ ...original, nutritionBasis: { ...original.nutritionBasis, carbs: 0 } }]);

  const combined = await patch({
    expectedVersion: entry.editVersion, changes: { name: "新配方", grams: 50, protein: 8.4, calories: 100 },
  });
  assert.equal(combined.status, 200);
  const updated = await read();
  assert.deepEqual(updated, {
    ...entry, name: "新配方", grams: 50, protein: 4.2, fat: 1, calories: 50,
    per100g: { calories: 100, protein: 8.4, carbs: 0, fat: 1.9 }, editVersion: updated.editVersion,
  });
  assert.deepEqual(await combined.json(), { entry: updated });
});

test("历史记录只改名不补写基准，修改单项营养沿用旧基准克数并保留其余数值", async () => {
  const basis = { grams: 80, calories: 201, protein: 8.5, carbs: 32.5, fat: 3.5 };
  for (const nutritionBasis of [null, basis]) {
    const record = { ...original, ...basis, foodId: null, nutritionBasis };
    const { patch, store, read } = fixture(record);
    const before = await read();
    assert.deepEqual(before.per100g, { calories: 251.25, protein: 10.625, carbs: 40.625, fat: 4.375 });
    const name = "旧食物";
    assert.equal((await patch({ expectedVersion: before.editVersion, changes: { name } })).status, 200);
    assert.deepEqual(store.mealEntry, [{ ...record, name }]);
    const changed = await patch({ expectedVersion: (await read()).editVersion, changes: { fat: 5 } });
    assert.equal(changed.status, 200);
    assert.deepEqual(structuredClone(store.mealEntry), [{ ...record, name, fat: 4, nutritionBasis: { ...basis, fat: 4 } }]);
    const resized = await patch({ grams: 160 });
    assert.equal(resized.status, 200);
    const { entry } = await resized.json();
    assert.equal(entry.fat, 8);
    assert.equal(entry.protein, 17);
    assert.equal(entry.calories, 402);
  }
});

test("编辑必须提供版本和允许变更的字段，拒绝越权、未来记录和混用移动或克数请求", async () => {
  const { patch, read, store, refreshes } = fixture();
  const expectedVersion = (await read()).editVersion;
  const changes = { name: "修改" };
  const valid = { expectedVersion, changes };
  for (const invalid of [
    {}, { name: " " }, { name: "长".repeat(101) }, { grams: 0 }, { grams: 5001 },
    { calories: 2001 }, { protein: 201 }, { fat: -1 }, { carbs: null }, { carbs: "3" },
    { ...changes, mealType: "snack" }, { ...changes, date: "2025-04-02" }, { ...changes, mealTime: null },
    { ...changes, foodId: null }, { ...changes, referenceCode: "X" }, { ...changes, userId: "other" },
    { ...changes, nutritionBasis: {} },
  ]) assert.equal((await patch({ expectedVersion, changes: invalid })).status, 400, JSON.stringify(invalid));
  for (const invalid of [
    { changes }, { expectedVersion }, { ...valid, ...move }, { ...valid, grams: 100 },
    { expectedVersion: "0".repeat(63), changes }, { expectedVersion: "A".repeat(64), changes },
  ]) assert.equal((await patch(invalid)).status, 400, JSON.stringify(invalid));
  assert.equal((await patch(valid, null)).status, 401);
  assert.equal((await patch(valid, "other")).status, 404);
  assert.equal((await patch(valid, "owner", randomUUID())).status, 404);
  assert.deepEqual(store.mealEntry, [original]);
  assert.deepEqual(refreshes, []);

  const future = { ...original, date: "9999-01-01" };
  const app = fixture(future);
  assert.equal((await app.patch({ expectedVersion: (await app.read()).editVersion, changes })).status, 400);
  assert.deepEqual(app.store.mealEntry, [future]);
  assert.deepEqual(app.refreshes, []);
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
