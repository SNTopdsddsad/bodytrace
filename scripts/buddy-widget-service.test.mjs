import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import vm from "node:vm";
import * as orm from "drizzle-orm";
import * as mysql from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql-proxy";
import ts from "typescript";
import { require as requireTs } from "tsx/cjs/api";

const schema = requireTs("../src/db/schema.ts", import.meta.url);
const rules = requireTs("../src/lib/buddy.ts", import.meta.url);
const date = "2026-12-12";
const noon = new Date(date + "T12:00:00+08:00");
const linkId = "1740a65d-0025-4fd1-b437-22be6743849b";
const invitation = {
  presetKey: "remind_meal", requestId: crypto.randomUUID(), bizDate: date, period: "lunch", linkId,
};

function load(path, modules) {
  const exports = {};
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  vm.runInNewContext(outputText, {
    exports, Date, Response, process: { env: {} },
    require(key) {
      if (!(key in modules)) throw new Error("未提供测试依赖 " + key);
      return modules[key];
    },
  });
  return exports;
}

// 让真实 Drizzle 生成的联表、归属、时间和删除条件在内存里执行。此处不模拟 InnoDB 行锁。
function fixture(t, duringSign) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  for (const key of ["user", "buddyMember", "buddyLink", "buddyNudge", "buddyInvite", "mealEntry", "mealPhoto"]) {
    const table = schema[key];
    const columns = Object.values(orm.getTableColumns(table)).map((column) => '"'+column.name+'"');
    sql.exec("CREATE TABLE " + orm.getTableName(table) + " (" + columns.join(", ") + ")");
  }
  sql.exec(`
    INSERT INTO bodytrace_user(id, name) VALUES ('a','甲'),('b','乙'),('c','丙');
    INSERT INTO bodytrace_buddy_link(id,user_a_id,user_b_id,status,created_at)
      VALUES ('${linkId}','a','b','active','2026-12-01 01:00:00');
    INSERT INTO bodytrace_buddy_member(user_id,link_id,buddy_user_id,share_photos,share_calories)
      VALUES ('a','${linkId}','b',1,1),('b','${linkId}','a',1,1);
    INSERT INTO bodytrace_meal_entry(user_id,date,meal_type,name,calories,created_at)
      VALUES ('a','${date}','lunch','米饭',200,'2026-12-12 03:30:00');
  `);
  const calls = { pushes: [], signs: [] };
  const db = drizzle(async (query, params, method) => {
    // 提醒记录唯一省略的字段 read_at 在 MySQL 中默认为 NULL。
    const plain = query.replace(/ for update$/i, "").replace(/, default, /i, ", null, ");
    const stmt = sql.prepare(plain);
    if (method === "execute") {
      const info = stmt.run(...params);
      return { rows: [{ insertId: info.lastInsertRowid, affectedRows: info.changes }] };
    }
    stmt.setReturnArrays(true);
    return { rows: stmt.all(...params) };
  });
  db.transaction = async (run) => {
    sql.exec("BEGIN");
    try {
      const result = await run(db);
      sql.exec("COMMIT");
      return result;
    } catch (error) {
      sql.exec("ROLLBACK");
      throw error;
    }
  };
  const service = load("../src/services/buddy.ts", {
    "node:crypto": crypto, "drizzle-orm": orm, "drizzle-orm/mysql-core": mysql,
    "@/db": { db }, "@/db/schema": schema, "@/lib/buddy": {
      ...rules, getBuddyNudgeCooldownSeconds: () => 900, getBuddyNudgeDailyLimit: () => 6,
    },
    "@/lib/date": requireTs("../src/lib/date.ts", import.meta.url),
    "@/lib/nutrition": requireTs("../src/lib/nutrition.ts", import.meta.url),
    "@/lib/cos": { getMealPhotoUrl: async (key) => {
      calls.signs.push(key);
      duringSign?.(sql);
      return "https://cos.invalid/" + key;
    } },
    "./goals": { getGoals: async () => ({ calories: 1600 }) },
    "./devices": { dispatchApnsToUser: async (id) => {
      calls.pushes.push(id);
      return { status: "sent" };
    } },
  });
  const photo = () => sql.exec(`INSERT INTO bodytrace_meal_photo(user_id,date,meal_type,thumb_key,created_at)
    VALUES ('b','${date}','lunch','peer-photo','2026-12-12 03:45:00')`);
  const snapshot = () => service.getBuddyWidgetSnapshot("a", noon);
  const send = (body = invitation) => service.sendBuddyNudge("a", body, noon);
  return { sql, calls, photo, snapshot, send, service };
}

test("无对端、非互指、关系失效或换绑时不查询搭子照片", async (t) => {
  for (const mutation of [
    "DELETE FROM bodytrace_buddy_member WHERE user_id='b'",
    "UPDATE bodytrace_buddy_member SET buddy_user_id='c' WHERE user_id='b'",
    "UPDATE bodytrace_buddy_link SET status='unbound'",
    "UPDATE bodytrace_buddy_member SET link_id='new' WHERE user_id='b'",
  ]) {
    const app = fixture(t);
    app.photo();
    app.sql.exec(mutation);
    const snapshot = await app.snapshot();
    assert.equal(snapshot.isBound, false);
    assert.equal(snapshot.buddy, null);
    assert.equal(snapshot.linkId, null);
    assert.equal(snapshot.me.meals.length, 0);
    assert.deepEqual(app.calls.signs, []);
  }
});

test("生成照片地址期间解绑或关闭共享，不向快照返回旧地址和标识", async (t) => {
  const unbound = fixture(t, (sql) => sql.exec("DELETE FROM bodytrace_buddy_member"));
  unbound.photo();
  const snapshot = await unbound.snapshot();
  assert.equal(snapshot.isBound, false);
  assert.deepEqual(Object.keys(snapshot.thumbnailUrls), []);
  const hidden = fixture(t, (sql) => sql.exec("UPDATE bodytrace_buddy_member SET share_photos=0,share_calories=0 WHERE user_id='b'"));
  hidden.photo();
  const today = await hidden.service.getBuddyToday("a", date, noon);
  assert.equal(today.buddy.photosShared, false);
  assert.equal(today.buddy.consumedKcal, null);
  assert.equal(today.buddy.meals[0].thumbKey, null);
  assert.equal(today.buddy.latestMeal.thumbUrl, null);
});

test("过期绑定、跨天、跨餐、自己空盘和对方已有照片时不发送、不扣额度", async (t) => {
  const app = fixture(t);
  for (const patch of [{ linkId: crypto.randomUUID() }, { bizDate: "2026-12-11" }, { period: "breakfast" }]) {
    await assert.rejects(app.send({ ...invitation, ...patch }), { status: 409 });
  }
  app.photo();
  await assert.rejects(app.send(), { status: 409 });
  app.sql.exec("DELETE FROM bodytrace_meal_photo; DELETE FROM bodytrace_meal_entry;");
  await assert.rejects(app.send(), { status: 409 });
  assert.deepEqual(app.calls.pushes, []);
  assert.equal((await app.snapshot()).remainingToday, 6);
});

test("有效邀请只发一次，回读快照保留绑定和冷却，App 主动捎话独立于空盘", async (t) => {
  const app = fixture(t);
  assert.equal((await app.send()).created, true);
  assert.equal((await app.send()).created, false);
  await assert.rejects(app.send({ ...invitation, period: "dinner" }), { status: 409 });
  await assert.rejects(app.send({ ...invitation, requestId: crypto.randomUUID() }), { status: 429 });
  assert.deepEqual(app.calls.pushes, ["b"]);
  const after = await app.snapshot();
  assert.equal(after.linkId, linkId);
  assert.equal(after.remainingToday, 5);
  assert.equal(after.lastNudgePreset, "remind_meal");
  assert.equal(after.cooldownUntilUtc, "2026-12-12T04:15:00.000Z");
  const manual = fixture(t);
  manual.photo();
  assert.equal((await manual.send({ presetKey: "cheer", requestId: crypto.randomUUID() })).created, true);
});

test("桌面入口拒绝无上下文和损坏的请求，失效时附带新快照", async (t) => {
  const app = fixture(t);
  const route = load("../src/app/api/v1/buddy/widget-nudge/route.ts", {
    "@/lib/buddy": rules,
    "@/lib/api-auth": { invalidBody: () => new Response(null, { status: 400 }) },
    "@/services/devices": { authenticateWidgetToken: async () => ({ userId: "a" }) },
    "@/services/buddy": { ...app.service, sendBuddyNudge: (_, body) => app.send(body), getBuddyWidgetSnapshot: app.snapshot },
  });
  const post = (body) => route.POST(new Request("https://example.invalid", { method: "POST", body }));
  for (const body of ["", "{", "{}", '{"presetKey":"remind_meal"}', JSON.stringify({ ...invitation, presetKey: "cheer" })]) {
    assert.equal((await post(body)).status, 400);
  }
  app.photo();
  const response = await post(JSON.stringify(invitation));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).snapshot.buddy.meals[0].mealType, "lunch");
  assert.deepEqual(app.calls.pushes, []);
});
