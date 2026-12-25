// 历史餐次复用、移动与编辑隔离集成测试。只创建合成账号，结束后按记录清理。
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { startLocalTestApp } from "./lib/local-test-app.mjs";

const { base, pool, stop } = await startLocalTestApp();
const createdEmails = [];
const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai" }).format(new Date());

function shift(dateStr, days) {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const yesterday = shift(today, -1);
const twoDaysAgo = shift(today, -2);
const tomorrow = shift(today, 1);
let passed = 0;

function check(name, condition) {
  assert(condition, name);
  passed += 1;
  console.log(`✓ ${name}`);
}

async function api(user, path, method = "GET", body, origin = base) {
  const response = await fetch(base + path, {
    method,
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
      Cookie: user?.cookie ?? "",
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: "manual",
    signal: AbortSignal.timeout(45_000),
  });
  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    /* 页面响应保留 HTML。 */
  }
  return { status: response.status, json, text, response };
}

async function signup() {
  const email = `meal_reuse_${randomUUID()}@bodytrace.dev`;
  createdEmails.push(email);
  const result = await api(null, "/api/auth/sign-up/email", "POST", {
    name: "餐次复用合成测试",
    email,
    password: "MealReuseTest2026!",
  });
  assert.equal(result.status, 200);
  return {
    id: result.json.user.id,
    cookie: result.response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; "),
  };
}

try {
  const a = await signup();
  const b = await signup();

  check("未登录无法查询历史餐次", (await api(null, "/api/v1/meals/recent")).status === 401);
  check(
    "未登录无法复用历史餐次",
    (
      await api(null, "/api/v1/meals/copy", "POST", {
        requestId: randomUUID(),
        date: today,
        mealType: "breakfast",
        sourceDate: yesterday,
        sourceMealType: "breakfast",
      })
    ).status === 401,
  );
  check(
    "伪造 Origin 的复用写请求被拒绝",
    (
      await api(
        a,
        "/api/v1/meals/copy",
        "POST",
        {
          requestId: randomUUID(),
          date: today,
          mealType: "breakfast",
          sourceDate: yesterday,
          sourceMealType: "breakfast",
        },
        "https://evil.example",
      )
    ).status === 401,
  );

  // 查询与请求体参数校验
  check("recent 拒绝溢出日历日期", (await api(a, "/api/v1/meals/recent?date=2026-02-30")).status === 400);
  check("recent 拒绝非法 days", (await api(a, "/api/v1/meals/recent?days=0")).status === 400);
  check("recent 拒绝超限 days", (await api(a, "/api/v1/meals/recent?days=31")).status === 400);
  check("recent 拒绝非整数 days", (await api(a, "/api/v1/meals/recent?days=7abc")).status === 400);
  check("recent 拒绝非法 mealType", (await api(a, "/api/v1/meals/recent?mealType=brunch")).status === 400);

  check(
    "copy 拒绝未来目标日期",
    (
      await api(a, "/api/v1/meals/copy", "POST", {
        requestId: randomUUID(),
        date: tomorrow,
        mealType: "breakfast",
        sourceDate: yesterday,
        sourceMealType: "breakfast",
      })
    ).status === 400,
  );
  check(
    "copy 拒绝复制到同一天同一餐次",
    (
      await api(a, "/api/v1/meals/copy", "POST", {
        requestId: randomUUID(),
        date: today,
        mealType: "breakfast",
        sourceDate: today,
        sourceMealType: "breakfast",
      })
    ).status === 400,
  );
  check(
    "copy 拒绝多余字段",
    (
      await api(a, "/api/v1/meals/copy", "POST", {
        requestId: randomUUID(),
        date: today,
        mealType: "breakfast",
        sourceDate: yesterday,
        sourceMealType: "breakfast",
        unexpected: true,
      })
    ).status === 400,
  );
  check(
    "copy 源餐次为空返回 404",
    (
      await api(a, "/api/v1/meals/copy", "POST", {
        requestId: randomUUID(),
        date: today,
        mealType: "breakfast",
        sourceDate: yesterday,
        sourceMealType: "breakfast",
      })
    ).status === 404,
  );

  // 构造昨日早餐：含个人食物（后续修改热量）、个人食物 1g（后续删除）、AI 一次性快照、迁移前无基准旧行 + 1 张餐照
  const foodA = (
    await api(a, "/api/v1/foods", "POST", {
      name: "复用测试鸡胸肉",
      calories: 120,
      protein: 24,
      carbs: 1,
      fat: 2,
      servingGrams: 150,
    })
  ).json.food;
  const foodB = (
    await api(a, "/api/v1/foods", "POST", {
      name: "复用测试奇亚籽",
      calories: 486,
      protein: 16.5,
      carbs: 42.1,
      fat: 30.7,
    })
  ).json.food;

  const entryA = (
    await api(a, "/api/v1/meals", "POST", {
      date: yesterday,
      mealType: "breakfast",
      mealTime: "08:17",
      foodId: foodA.id,
      grams: 200,
    })
  ).json.entry;
  const entryB = (
    await api(a, "/api/v1/meals", "POST", {
      date: yesterday,
      mealType: "breakfast",
      foodId: foodB.id,
      grams: 1,
    })
  ).json.entry;
  const entryAi = (
    await api(a, "/api/v1/meals", "POST", {
      date: yesterday,
      mealType: "breakfast",
      foodId: null,
      name: "手工豆浆（AI 估算）",
      grams: 300,
      calories: 32,
      protein: 3.1,
      carbs: 2.2,
      fat: 1.5,
    })
  ).json.entry;
  const entryLegacy = (
    await api(a, "/api/v1/meals", "POST", {
      date: yesterday,
      mealType: "breakfast",
      foodId: null,
      name: "迁移前旧全麦面包",
      grams: 80,
      calories: 250,
      protein: 10,
      carbs: 45,
      fat: 3.5,
    })
  ).json.entry;
  // 模拟迁移前无 nutrition_basis 的旧数据行
  await pool.execute(
    "UPDATE bodytrace_meal_entry SET nutrition_basis = NULL WHERE id = ? AND user_id = ?",
    [entryLegacy.id, a.id],
  );
  // 模拟源餐次存在一张历史餐照，验证复制时不带照片
  await pool.execute(
    `INSERT INTO bodytrace_meal_photo
      (id, user_id, date, meal_type, object_key, thumb_key, mime_type, byte_size, width, height, position)
     VALUES (?, ?, ?, 'breakfast', ?, ?, 'image/webp', 1234, 800, 600, 0)`,
    [randomUUID(), a.id, yesterday, `test/${randomUUID()}.webp`, `test/${randomUUID()}_t.webp`],
  );

  // 修改 foodA 营养值并删除 foodB，验证复用严格沿用历史记录时的营养基准
  assert.equal((await api(a, `/api/v1/foods/${foodA.id}`, "PATCH", { calories: 999 })).status, 200);
  assert.equal((await api(a, `/api/v1/foods/${foodB.id}`, "DELETE")).status, 200);

  // 再在前天记一条午餐，验证筛选与排序
  assert.equal(
    (
      await api(a, "/api/v1/meals", "POST", {
        date: twoDaysAgo,
        mealType: "lunch",
        foodId: null,
        name: "前天沙拉",
        grams: 250,
        calories: 80,
        protein: 4,
        carbs: 8,
        fat: 3,
      })
    ).status,
    201,
  );

  // SSR 首屏检查：今日早餐为空时，首页与日记页直接渲染“复用昨天早餐”
  const homeHtml = await api(a, "/");
  const diaryHtml = await api(a, "/diary");
  check(
    "首页与日记页 SSR 首屏直接展示最近一次同餐次快捷复用入口",
    homeHtml.status === 200 &&
      diaryHtml.status === 200 &&
      homeHtml.text.includes("复用昨天早餐") &&
      diaryHtml.text.includes("复用昨天早餐"),
  );

  // 查询近 14 天历史餐次
  const recentAll = await api(a, `/api/v1/meals/recent?date=${today}&days=14`);
  assert.equal(recentAll.status, 200);
  assert.equal(recentAll.json.meals.length, 2);
  assert.equal(recentAll.json.meals[0].date, yesterday);
  assert.equal(recentAll.json.meals[0].mealType, "breakfast");
  assert.equal(recentAll.json.meals[0].itemCount, 4);
  assert.deepEqual(
    recentAll.json.meals[0].items.map((item) => item.name),
    [entryA.name, entryB.name, entryAi.name, entryLegacy.name],
  );
  const recentBreakfastOnly = await api(
    a,
    `/api/v1/meals/recent?date=${today}&days=14&mealType=breakfast`,
  );
  assert.equal(recentBreakfastOnly.status, 200);
  assert.equal(recentBreakfastOnly.json.meals.length, 1);
  check("GET /api/v1/meals/recent 按日期倒序聚合历史餐次且支持餐次筛选", true);

  const singleDay = await api(a, `/api/v1/meals/recent?date=${yesterday}&days=1`);
  assert.equal(singleDay.status, 200);
  assert.deepEqual(singleDay.json.meals.map((meal) => meal.date), [yesterday]);
  check("days=1 只返回基准日的餐次", true);

  const windowStart = shift(today, -13);
  for (const date of [windowStart, shift(today, -14)]) {
    const result = await api(a, "/api/v1/meals", "POST", {
      date, mealType: "snack", name: "窗口边界测试苹果", grams: 100, calories: 52,
    });
    assert.equal(result.status, 201);
  }
  const defaultWindow = await api(a, `/api/v1/meals/recent?date=${today}&mealType=snack`);
  assert.equal(defaultWindow.status, 200);
  assert.deepEqual(defaultWindow.json.meals.map((meal) => meal.date), [windowStart]);
  check("默认 14 天窗口包含首日，排除首日前一天", true);

  // 账号 B 看不到且不能复制账号 A 的历史餐次
  assert.equal((await api(b, `/api/v1/meals/recent?date=${today}&days=14`)).json.meals.length, 0);
  assert.equal(
    (
      await api(b, "/api/v1/meals/copy", "POST", {
        requestId: randomUUID(),
        date: today,
        mealType: "breakfast",
        sourceDate: yesterday,
        sourceMealType: "breakfast",
      })
    ).status,
    404,
  );
  check("历史餐次查询与复用严格按账号隔离", true);

  // 首次复用昨日早餐到今日早餐
  const copyRequestId = randomUUID();
  const copied = await api(a, "/api/v1/meals/copy", "POST", {
    requestId: copyRequestId,
    date: today,
    mealType: "breakfast",
    sourceDate: yesterday,
    sourceMealType: "breakfast",
  });
  assert.equal(copied.status, 201);
  const entries = copied.json.entries;
  assert.equal(entries.length, 4);
  assert.deepEqual(
    entries.map((entry) => entry.name),
    [entryA.name, entryB.name, entryAi.name, entryLegacy.name],
  );
  assert(entries.every((entry) => !("nutritionBasis" in entry) && entry.date === today && entry.mealType === "breakfast"));
  assert(entries.every(entry => /^[0-9a-f]{64}$/.test(entry.editVersion)));
  assert.deepEqual(entries[0].per100g, { calories: 120, protein: 24, carbs: 1, fat: 2 });
  // entryA 沿用原 120 kcal/100g 基准（200g = 240 kcal），不是修改后的 999，并保留 foodId
  assert.equal(entries[0].foodId, foodA.id);
  assert.equal(entries[0].calories, 240);
  assert.equal(entries[0].protein, 48);
  // 已删食物 B 的 foodId 为 null，但改回 100g 能恢复原始每 100g 营养基准
  assert.equal(entries[1].foodId, null);
  const resizedB = (await api(a, `/api/v1/meals/${entries[1].id}`, "PATCH", { grams: 100 })).json.entry;
  assert.equal(resizedB.calories, 486);
  assert.equal(resizedB.protein, 16.5);
  assert.equal(resizedB.carbs, 42.1);
  assert.equal(resizedB.fat, 30.7);
  // AI 一次性快照与迁移前旧行均保真且可改克数往返
  assert.equal(entries[2].foodId, null);
  assert.equal(entries[2].calories, 96);
  const resizedLegacyHalf = (await api(a, `/api/v1/meals/${entries[3].id}`, "PATCH", { grams: 40 })).json.entry;
  assert.equal(resizedLegacyHalf.calories, 100);
  const resizedLegacyBack = (await api(a, `/api/v1/meals/${entries[3].id}`, "PATCH", { grams: 80 })).json.entry;
  assert.equal(resizedLegacyBack.calories, 200);
  // 改 foodA 复制条目的克数也按历史 120 kcal/100g 重算
  const resizedA = (await api(a, `/api/v1/meals/${entries[0].id}`, "PATCH", { grams: 100 })).json.entry;
  assert.equal(resizedA.calories, 120);
  // 今日早餐没有复制昨日照片，且顺序与源餐一致
  const todayMeals = (await api(a, `/api/v1/meals?date=${today}`)).json;
  assert.equal(todayMeals.photos.length, 0);
  assert.deepEqual(
    todayMeals.entries.map((entry) => entry.id),
    entries.map((entry) => entry.id),
  );
  check("整餐复用保真沿用历史营养基准（含修改食物、已删食物、AI 快照与旧行），顺序一致且不复制餐照", true);

  // 同编号、同载荷重放 -> 200 且不重复创建
  const replay = await api(a, "/api/v1/meals/copy", "POST", {
    requestId: copyRequestId,
    date: today,
    mealType: "breakfast",
    sourceDate: yesterday,
    sourceMealType: "breakfast",
  });
  assert.equal(replay.status, 200);
  assert.deepEqual(
    replay.json.entries.map((entry) => entry.id),
    entries.map((entry) => entry.id),
  );
  assert.equal((await api(a, `/api/v1/meals?date=${today}`)).json.entries.length, 4);
  check("相同 requestId 与载荷幂等重放返回 200，不产生重复记录", true);

  // 同编号换目标餐次 -> 409
  const conflictOtherSlot = await api(a, "/api/v1/meals/copy", "POST", {
    requestId: copyRequestId,
    date: today,
    mealType: "dinner",
    sourceDate: yesterday,
    sourceMealType: "breakfast",
  });
  assert.equal(conflictOtherSlot.status, 409);
  check("相同 requestId 用于其他餐次返回 409", true);

  // 支持当天跨餐次复用（今日早餐 -> 今日午餐）
  const sameDayCrossMealReqId = randomUUID();
  const crossMeal = await api(a, "/api/v1/meals/copy", "POST", {
    requestId: sameDayCrossMealReqId,
    date: today,
    mealType: "lunch",
    sourceDate: today,
    sourceMealType: "breakfast",
  });
  assert.equal(crossMeal.status, 201);
  assert.equal(crossMeal.json.entries.length, 4);
  check("支持当天跨餐次复用（如今日早餐复用到今日午餐）", true);

  // 删除某次复制的全部条目后，重放原 requestId 返回 409，不能复活已删记录
  for (const row of crossMeal.json.entries) {
    assert.equal((await api(a, `/api/v1/meals/${row.id}`, "DELETE")).status, 200);
  }
  const replayDeleted = await api(a, "/api/v1/meals/copy", "POST", {
    requestId: sameDayCrossMealReqId,
    date: today,
    mealType: "lunch",
    sourceDate: today,
    sourceMealType: "breakfast",
  });
  assert.equal(replayDeleted.status, 409);
  check("已全部删除的复用记录重放原 requestId 返回 409，不重新创建", true);

  // 不同用户可以使用相同的 requestId UUID 互不冲突
  assert.equal(
    (
      await api(b, "/api/v1/meals", "POST", {
        date: yesterday,
        mealType: "snack",
        foodId: null,
        name: "B 账号酸奶",
        grams: 150,
        calories: 70,
        protein: 3,
        carbs: 10,
        fat: 2,
      })
    ).status,
    201,
  );
  const bReuseSameUuid = await api(b, "/api/v1/meals/copy", "POST", {
    requestId: copyRequestId,
    date: today,
    mealType: "snack",
    sourceDate: yesterday,
    sourceMealType: "snack",
  });
  assert.equal(bReuseSameUuid.status, 201);
  check("不同账号的 requestId 命名空间相互隔离", true);

  // foodA 已从 120 改为 999 kcal。移动必须保留原记录及隐藏的营养基准，不能按食物库重新记餐。
  const entryPath = `/api/v1/meals/${entryA.id}`;
  const move = { expectedMealType: "breakfast", mealType: "dinner" };
  const readRows = async () => (await pool.execute(
    "SELECT * FROM bodytrace_meal_entry WHERE user_id = ? AND date = ? ORDER BY id",
    [a.id, yesterday],
  ))[0];
  async function readSummary() {
    const result = await api(a, `/api/v1/summary?date=${yesterday}`);
    assert.equal(result.status, 200);
    const { totals, byMeal } = result.json;
    return { totals, ...Object.fromEntries(byMeal.map(meal => [meal.mealType, meal])) };
  }
  const beforeRows = await readRows();
  const expectedRows = mealType => beforeRows.map(row => row.id === entryA.id ? { ...row, meal_type: mealType } : row);
  const before = await readSummary();
  assert.deepEqual(before.breakfast.entries.find(row => row.id === entryA.id), entryA);
  assert.equal((await api(b, entryPath, "PATCH", move)).status, 404);
  let movedVersion;
  for (let attempt = 0; attempt < 2; attempt++) {
    const moved = await api(a, entryPath, "PATCH", move);
    assert.equal(moved.status, 200);
    movedVersion ??= moved.json.entry.editVersion;
    assert.match(movedVersion, /^[0-9a-f]{64}$/);
    assert.notEqual(movedVersion, entryA.editVersion);
    assert.deepEqual(moved.json.entry, { ...entryA, mealType: "dinner", editVersion: movedVersion });
    assert.deepEqual(await readRows(), expectedRows("dinner"));
  }
  check("移动和重试只改变原行餐次，保留记录编号、餐食时间、营养快照及食物关联", true);

  const after = await readSummary();
  assert.deepEqual(after.totals, before.totals);
  assert.notEqual(after.breakfast.version, before.breakfast.version);
  assert.notEqual(after.dinner.version, before.dinner.version);
  assert.deepEqual(after.breakfast.entries, before.breakfast.entries.filter(entry => entry.id !== entryA.id));
  assert.deepEqual(after.dinner.entries, [{ ...entryA, mealType: "dinner", editVersion: movedVersion }]);
  assert.equal(before.breakfast.photos.length, 1);
  assert.deepEqual(after.breakfast.photos.map(photo => photo.id), before.breakfast.photos.map(photo => photo.id));
  assert.deepEqual(after.dinner.photos, []);
  check("移动更新来源和目标餐次版本，全天营养合计不变，原餐照留在原餐次", true);

  const competing = await Promise.all(["lunch", "snack"].map(mealType =>
    api(a, entryPath, "PATCH", { expectedMealType: "dinner", mealType }),
  ));
  assert.deepEqual(competing.map(result => result.status).sort(), [200, 409]);
  const winner = competing.find(result => result.status === 200).json.entry;
  assert.ok(["lunch", "snack"].includes(winner.mealType));
  assert.deepEqual(await readRows(), expectedRows(winner.mealType));
  check("两台设备并发移往不同餐次时只有一方成功，另一方收到冲突，记录不丢失或重复", true);

  const current = (await readSummary())[winner.mealType];
  assert.deepEqual(current.entries, [winner]);
  const edit = name => ({ expectedVersion: winner.editVersion, changes: { name } });
  assert.equal((await api(b, entryPath, "PATCH", edit("越权修改"))).status, 404);
  const names = ["第一台设备修改", "第二台设备修改"];
  const edits = await Promise.all(names.map(name => api(a, entryPath, "PATCH", edit(name))));
  assert.deepEqual(edits.map(result => result.status).sort(), [200, 409]);
  const index = edits.findIndex(result => result.status === 200);
  const renamed = edits[index].json.entry;
  assert.notEqual(renamed.editVersion, winner.editVersion);
  assert.deepEqual(renamed, { ...winner, name: names[index], editVersion: renamed.editVersion });
  const renamedRows = expectedRows(winner.mealType).map(row => row.id === entryA.id ? { ...row, name: names[index] } : row);
  assert.deepEqual(await readRows(), renamedRows);
  const library = (await api(a, "/api/v1/foods")).json.foods.find(food => food.id === foodA.id);
  assert.equal(library.name, foodA.name);
  assert.equal(library.calories, 999);
  check("两台设备同时改名只有一方成功，仅改当前记录名称，食物库和原始营养基准不变", true);

  const latest = (await readSummary())[winner.mealType];
  assert.deepEqual(latest.entries, [renamed]);
  assert.notEqual(latest.version, current.version);
  const clear = version => api(a, "/api/v1/meals", "DELETE", { date: yesterday, mealType: winner.mealType, version });
  assert.equal((await clear(current.version)).status, 409);
  assert.deepEqual(await readRows(), renamedRows);
  const cleared = await clear(latest.version);
  assert.equal(cleared.status, 200);
  assert.deepEqual(cleared.json.cleared, { mealEntries: 1, mealPhotos: 0 });
  assert.equal((await api(a, entryPath, "PATCH", edit("已删除"))).status, 404);
  assert.deepEqual(await readRows(), beforeRows.filter(row => row.id !== entryA.id));
  check("改名使整餐旧清空版本失效，用新版本清空后编辑旧记录不能复活条目", true);

  // 一键清空释放当前用户的复用幂等记录，不影响其他账号
  assert.equal((await api(a, "/api/v1/records", "DELETE")).status, 200);
  const [[aCopyReqs]] = await pool.execute(
    "SELECT COUNT(*) AS count FROM bodytrace_meal_copy_request WHERE user_id = ?",
    [a.id],
  );
  const [[bCopyReqs]] = await pool.execute(
    "SELECT COUNT(*) AS count FROM bodytrace_meal_copy_request WHERE user_id = ?",
    [b.id],
  );
  check("一键清空同步清理当前用户的复用幂等记录且不影响他人", aCopyReqs.count === 0 && bCopyReqs.count === 1);

  console.log(`\n${passed} 项餐次复用、移动与编辑集成检查通过。`);
} finally {
  try {
    await stop();
  } finally {
    try {
      for (const email of createdEmails) {
        await pool.execute("DELETE FROM bodytrace_user WHERE email = ?", [email]);
      }
    } finally {
      await pool.end();
    }
  }
}
