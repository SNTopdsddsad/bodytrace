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
  for (const key of ["user", "session", "deviceToken", "buddyMember", "buddyLink", "buddyNudge", "buddyInvite", "mealEntry", "mealPhoto"]) {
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
    calls.beforeQuery?.(query, sql);
    // 提醒记录唯一省略的字段 read_at 在 MySQL 中默认为 NULL。
    const plain = query.replace(/ for update$/i, "").replace(/, default, /i, ", null, ");
    const stmt = sql.prepare(plain);
    params = params.map((value) => typeof value === "boolean" ? Number(value) : value);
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
  const membership = load("../src/services/buddy-membership.ts", {
    "drizzle-orm": orm, "@/db/schema": schema,
  });
  const devices = load("../src/services/devices.ts", {
    "drizzle-orm": orm, "@/db": { db }, "@/db/schema": schema, "@/lib/buddy": rules,
    "./buddy-membership": membership,
    "@/lib/apns": {
      isApnsConfigured: () => true,
      sendApnsNotification: async (packet) => {
        calls.pushes.push(packet);
        return calls.onDispatch?.(packet) ?? { ok: true };
      },
    },
  });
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
    "./buddy-membership": membership,
    "./devices": { ...devices, dispatchApnsToUser: async (id) => {
      calls.pushes.push(id);
      return { status: "sent" };
    } },
  });
  const photo = () => sql.exec(`INSERT INTO bodytrace_meal_photo(user_id,date,meal_type,thumb_key,created_at)
    VALUES ('b','${date}','lunch','peer-photo','2026-12-12 03:45:00')`);
  const snapshot = () => service.getBuddyWidgetSnapshot("a", noon);
  const send = (body = invitation) => service.sendBuddyNudge("a", body, noon);
  return { sql, calls, photo, snapshot, send, service, db, devices };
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
  assert.equal(today.buddy.meals[0].photos.length, 0);
  assert.equal(today.buddy.meals[0].photoCount, 0);
  const hiddenSnapshot = await hidden.snapshot();
  assert.deepEqual(hiddenSnapshot.buddy.meals[0].thumbKeys, []);
  assert.equal(hiddenSnapshot.buddy.meals[0].coverLowQuality, false);
  assert.deepEqual(Object.keys(hiddenSnapshot.thumbnailUrls), []);
});

test("设封面按加餐时段互斥，跨界照片跟随食物，已删、身材照和他人照片不能设置", async (t) => {
  const { sql, db, snapshot, service, calls } = fixture(t);
  const { setMealPhotoCover } = load("../src/services/meal-photos.ts", {
    "node:crypto": crypto, "drizzle-orm": orm, "@/db": { db }, "@/db/schema": schema,
    "@/lib/buddy": rules, "@/lib/nutrition": requireTs("../src/lib/nutrition.ts", import.meta.url),
    "@/lib/meal-photo-image": {}, "@/lib/meal-photo": {}, "./meal-slot": {},
    "@/lib/cos": { getMealPhotoUrl: async (key) => "https://cos.invalid/" + key },
  });
  sql.exec(`
    INSERT INTO bodytrace_meal_entry(user_id,date,meal_type,name,calories,created_at)
      VALUES ('b','${date}','snack','茶',5,'2026-12-12 12:59:50');
    INSERT INTO bodytrace_meal_photo(id,user_id,date,meal_type,thumb_key,created_at,position,is_cover,is_low_quality,deleted_at) VALUES
      ('tea','b','${date}','snack','tea','2026-12-12 08:00:00',0,1,0,NULL),
      ('cross','b','${date}','snack','cross','2026-12-12 13:00:04',1,0,1,NULL),
      ('late','b','${date}','snack','late','2026-12-12 14:30:00',2,0,0,NULL),
      ('gone','b','${date}','snack','gone','2026-12-12 14:40:00',3,0,0,'2026-12-12 15:00:00'),
      ('body','b','${date}','body','body','2026-12-12 08:00:00',0,0,0,NULL)
  `);
  assert.equal((await setMealPhotoCover("a", "tea")).status, 404);
  assert.equal((await setMealPhotoCover("b", "body")).status, 404);
  assert.equal((await setMealPhotoCover("b", "gone")).status, 409);
  for (const id of ["late", "cross"]) assert.equal((await setMealPhotoCover("b", id)).photo.isCover, true);
  const { buddy } = await service.getBuddyToday("a", date, noon);
  assert.deepEqual(buddy.meals.map(m => m.photos.map(p => p.isCover)), [[true, false], [true]]);
  assert.equal(buddy.meals[0].thumbUrl, "https://cos.invalid/cross");
  assert.equal(buddy.meals[0].coverLowQuality, false);
  const widget = await snapshot();
  assert.deepEqual(widget.buddy.meals.map(m => m.thumbKeys), buddy.meals.map(m => m.photos.map(p => p.thumbKey)));
  assert.equal(widget.buddy.meals[0].coverLowQuality, false);
  assert.equal(Object.keys(widget.thumbnailUrls).length, 3);
  await service.notifyBuddyWidgetRefresh("b", "2001-01-01");
  assert.deepEqual(calls.pushes, []);
});

test("今日纸条按绑定、业务日和稳定顺序取最新 12 条，跨日冷却独立计算", async (t) => {
  const { sql, service } = fixture(t);
  const insert = sql.prepare(`INSERT INTO bodytrace_buddy_nudge
    (id,link_id,biz_date,sender_user_id,receiver_user_id,preset_key,message,created_at)
    VALUES (?,?,?,?,?,'cheer','加油',?)`);
  insert.run("old", linkId, "2026-12-11", "a", "b", "2026-12-11 15:55:00");
  insert.run("other", "other-link", date, "b", "a", "2026-12-11 16:01:30");
  const today = () => service.getBuddyToday("a", date, new Date("2026-12-11T16:02:00Z"));
  const empty = await today();
  assert.equal(empty.todayNudges.length, 0);
  assert.equal(empty.latestSentNudge.id, "old");
  assert.equal(empty.nudgeCooldownSeconds, 480);
  for (let i = 0; i < 13; i++) {
    insert.run(String(i).padStart(2, "0"), linkId, date, "b", "a", "2026-12-11 16:01:00");
  }
  const full = await today();
  assert.equal(full.todayNudges.length, 12);
  assert.equal(full.todayNudges[0].id, "12");
  assert.equal(full.todayNudges.at(-1).id, "01");
  assert.equal(full.latestReceivedNudge.isFromMe, false);
  assert.equal(full.nudgeCooldownSeconds, 480);
  sql.exec("DELETE FROM bodytrace_buddy_member");
  assert.equal((await today()).todayNudges.length, 0);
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
  assert.equal((await app.service.getBuddyToday("a", date, noon)).todayNudges[0].isFromMe, true);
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

function endpoint(app, path) {
  return load("../src/app/api/v1/" + path + "/route.ts", {
    "@/lib/buddy": rules,
    "@/lib/api-auth": {
      requireSession: async () => ({ user: { id: "a" }, session: { id: "login-a" } }),
      getSession: async () => ({ user: { id: "a" }, session: { id: "login-a" } }),
      invalidBody: () => new Response(null, { status: 400 }),
      unauthorized: () => new Response(null, { status: 401 }),
    },
    "@/services/buddy": app.service,
    "@/services/devices": app.devices,
  });
}

function mutation(app, path, method, body) {
  return endpoint(app, path)[method](new Request("https://fixture.invalid", { method, body }));
}

function addSession(app, id) {
  app.sql.prepare("INSERT INTO bodytrace_session(id,user_id,created_at,expires_at) VALUES(?,?,?,?)")
    .run("login-" + id, id, "2001-01-01 00:00:00", "2099-01-01 00:00:00");
}

const deviceData = { deviceId: "local-device-001", platform: "ios", apnsEnvironment: "sandbox" };
const tokenA = "ab".repeat(32);
const tokenB = "cd".repeat(32);

function register(app, id = "a", patch = {}) {
  return app.devices.upsertDevicePushToken(id, { ...deviceData, ...patch }, "login-" + id);
}

function widgetRequest(registration) {
  return new Request("https://fixture.invalid", { headers: { "X-Widget-Token": registration.widgetToken } });
}

test("绑定已变化的五种写入都返回同一 409，无更新、无通知、无登记", async (t) => {
  const app = fixture(t);
  addSession(app, "a");
  const expectedLinkId = crypto.randomUUID();
  for (const [path, method, extra] of [
    ["buddy/preferences", "PATCH", { shareCalories: false }],
    ["buddy", "DELETE", {}],
    ["buddy/nudge", "POST", { presetKey: "cheer" }],
    ["buddy/nudges/read", "POST", {}],
    ["devices/push-token", "PUT", deviceData],
  ]) {
    const response = await mutation(app, path, method, JSON.stringify({ ...extra, expectedLinkId }));
    assert.equal(response.status, 409, path);
    assert.equal((await response.json()).code, "BUDDY_LINK_CHANGED");
    assert.equal((await mutation(app, path, method, JSON.stringify({ ...extra, expectedLinkId: "bad" }))).status, 400);
  }
  const today = await app.service.getBuddyToday("a", date, noon);
  assert.equal(today.linkId, linkId);
  assert.equal(today.myPreferences.shareCalories, true);
  assert.equal(today.todayNudges.length, 0);
  assert.equal(app.sql.prepare("SELECT COUNT(*) AS n FROM bodytrace_device_token").get().n, 0);
  assert.deepEqual(app.calls.pushes, []);
});

test("解绑、已读、提醒、设备撤回只兼容无正文，损坏请求绝不降级", async (t) => {
  const app = fixture(t);
  addSession(app, "a");
  const registered = await register(app);
  const request = widgetRequest(registered);
  for (const [path, method] of [
    ["buddy", "DELETE"], ["buddy/nudges/read", "POST"], ["buddy/nudge", "POST"], ["devices/push-token", "DELETE"],
  ]) {
    for (const raw of ["{", " ", "null", "[]", '{"unrelated":true}']) {
      assert.equal((await mutation(app, path, method, raw)).status, 400);
    }
  }
  assert.equal((await app.devices.authenticateWidgetToken(request)).userId, "a");
  assert.equal((await mutation(app, "buddy/nudges/read", "POST")).status, 200);
  assert.equal((await mutation(app, "buddy/nudge", "POST")).status, 201);
  assert.equal((await mutation(app, "buddy", "DELETE")).status, 200);
  assert.equal(await app.devices.authenticateWidgetToken(request), null);
  assert.equal((await mutation(app, "devices/push-token", "DELETE")).status, 200);
});

test("同桌写入正常生效，已读只覆盖此桌，重复纸条回显关系编号并且不重复推送", async (t) => {
  const app = fixture(t);
  const { sql, service } = app;
  const insert = sql.prepare("INSERT INTO bodytrace_buddy_nudge (id,link_id,sender_user_id,receiver_user_id) VALUES (?,?,'b','a')");
  insert.run("other", crypto.randomUUID());
  insert.run("current", linkId);
  assert.equal(await service.markBuddyNudgesRead("a", noon, linkId), 1);
  assert.equal(sql.prepare("SELECT id FROM bodytrace_buddy_nudge WHERE read_at IS NULL").get().id, "other");
  const changed = await service.updateBuddyPreferences("a", { expectedLinkId: linkId, sharePhotos: false });
  assert.equal(changed.shareCalories, true);
  assert.equal(changed.sharePhotos, false);
  const body = JSON.stringify({ expectedLinkId: linkId, presetKey: "cheer", requestId: crypto.randomUUID() });
  const first = await mutation(app, "buddy/nudge", "POST", body);
  assert.equal(first.status, 201);
  assert.equal((await first.json()).linkId, linkId);
  assert.equal((await mutation(app, "buddy/nudge", "POST", body)).status, 200);
  assert.deepEqual(app.calls.pushes, ["b", "b"]);
});

test("预读与事务加锁之间换绑不会把旧纸条发给新人", async (t) => {
  const app = fixture(t);
  let swapped = false;
  app.calls.beforeQuery = (query, sql) => {
    if (swapped || !/for update$/i.test(query)) return;
    swapped = true;
    sql.exec("UPDATE bodytrace_buddy_link SET status='unbound'; DELETE FROM bodytrace_buddy_member;");
  };
  await assert.rejects(app.send({ presetKey: "cheer", requestId: crypto.randomUUID(), expectedLinkId: linkId }),
    { status: 409, code: "BUDDY_LINK_CHANGED" });
  assert.equal(swapped, true);
  assert.deepEqual(app.calls.pushes, []);
});

test("双方解绑即撤回旧凭据，同会话在新绑定后可以复用旧版设备编号", async (t) => {
  const app = fixture(t);
  addSession(app, "a");
  addSession(app, "b");
  const mine = widgetRequest(await register(app, "a", { expectedLinkId: linkId, apnsToken: tokenA }));
  const peer = widgetRequest(await register(app, "b", { apnsToken: tokenB }));
  const revoked = await app.db.transaction((tx) => app.service.unbindBuddyAndRevokeDevicesInTx(tx, "a", noon, linkId));
  assert.equal(await app.devices.authenticateWidgetToken(mine), null);
  assert.equal(await app.devices.authenticateWidgetToken(peer), null);
  assert.deepEqual(app.calls.pushes, []);
  await revoked.notify();
  assert.equal(app.calls.pushes.length, 2);
  assert.ok(app.calls.pushes.every(({ payload, expirationEpochSec }) =>
    payload.btType === "buddy_unbound" && !payload.aps.alert && expirationEpochSec === 0));
  await assert.rejects(register(app, "a", { expectedLinkId: linkId }), { status: 409, code: "BUDDY_LINK_CHANGED" });
  await assert.rejects(register(app, "a", { apnsToken: tokenA }), { status: 409 });
  const replacement = crypto.randomUUID();
  app.sql.prepare("INSERT INTO bodytrace_buddy_link(id,user_a_id,user_b_id,status,created_at) VALUES (?,'a','b','active','2098-04-01 00:00:00')").run(replacement);
  app.sql.prepare("INSERT INTO bodytrace_buddy_member (user_id,link_id,buddy_user_id) VALUES ('a',?,'b'), ('b',?,'a')").run(replacement, replacement);
  for (const [owner, token] of [["a", tokenA], ["b", tokenB]]) {
    const next = await register(app, owner, { apnsToken: token });
    const renewed = await register(app, owner);
    assert.equal(renewed.hasApnsToken, true);
    assert.equal(await app.devices.authenticateWidgetToken(widgetRequest(next)), null);
    assert.equal((await app.devices.authenticateWidgetToken(widgetRequest(renewed))).userId, owner);
  }
});

test("设备轮换、换号、清场及过期会话都不能恢复旧授权", async (t) => {
  const app = fixture(t);
  addSession(app, "a");
  addSession(app, "b");
  const first = await register(app, "a", { apnsToken: tokenA });
  const a = await register(app, "a", { apnsToken: tokenB });
  assert.equal(await app.devices.authenticateWidgetToken(widgetRequest(first)), null);
  app.sql.exec("UPDATE bodytrace_session SET created_at='2097-01-01 00:00:00' WHERE user_id='b'");
  const b = await register(app, "b", { apnsToken: tokenB });
  assert.equal(await app.devices.authenticateWidgetToken(widgetRequest(a)), null);
  await assert.rejects(register(app, "a", { apnsToken: tokenB }), { status: 409 });
  assert.equal((await app.devices.authenticateWidgetToken(widgetRequest(b))).userId, "b");
  app.sql.exec("UPDATE bodytrace_session SET created_at='2001-01-01 00:00:00' WHERE user_id='b'");
  await app.db.transaction((tx) => app.devices.revokeBuddyDevicesInTx(tx, ["b"]));
  assert.equal(await app.devices.authenticateWidgetToken(widgetRequest(b)), null);
  await assert.rejects(register(app, "b", { apnsToken: tokenB }), { status: 409 });
  app.sql.exec("DELETE FROM bodytrace_session WHERE user_id='b'");
  await assert.rejects(register(app, "b", { deviceId: "another-device" }), { status: 401 });
});

test("APNs 清理迟到的失效通知不会抹掉轮换后的新令牌，也不向失效关系发送", async (t) => {
  const app = fixture(t);
  addSession(app, "a");
  await register(app, "a", { apnsToken: tokenA });
  const send = (expectedLinkId) => app.devices.dispatchApnsToUser("a", {
    expectedLinkId, priority: 5, pushType: "background", payload: { btType: "buddy_sync" },
  });
  assert.equal((await send(crypto.randomUUID())).status, "no_devices");
  app.calls.onDispatch = () => {
    app.sql.prepare("UPDATE bodytrace_device_token SET apns_token=?").run(tokenB);
    return { ok: false, invalidToken: true };
  };
  assert.equal((await send(linkId)).invalidatedCount, 0);
  delete app.calls.onDispatch;
  assert.equal((await send(linkId)).sentCount, 1);
  assert.deepEqual(app.calls.pushes.map((p) => p.token), [tokenA, tokenB]);
});

test("组件签名期间凭证撤销时拒绝回落到主会话，发送事务内也复核原凭证", async (t) => {
  const app = fixture(t, (sql) => sql.exec("UPDATE bodytrace_device_token SET widget_token_hash=NULL"));
  addSession(app, "a");
  const request = widgetRequest(await register(app));
  const auth = await app.devices.authenticateWidgetToken(request);
  app.photo();
  const route = endpoint({ ...app, service: { ...app.service, getBuddyWidgetSnapshot: app.snapshot } }, "buddy/widget-snapshot");
  assert.equal((await route.GET(request)).status, 401);
  assert.equal((await route.GET(request)).status, 401);
  app.sql.exec("DELETE FROM bodytrace_meal_photo");
  await assert.rejects(app.service.sendBuddyNudge("a", invitation, noon, auth), { status: 401 });
  assert.deepEqual(app.calls.pushes, []);
});

test("组件服务铃写入已成功但回读失败时维持成功回执", async (t) => {
  const app = fixture(t);
  addSession(app, "a");
  const registered = await register(app);
  const route = endpoint({ ...app, service: { ...app.service,
    sendBuddyNudge: (id, input, _, auth) => app.service.sendBuddyNudge(id, input, noon, auth),
    getBuddyWidgetSnapshot: async () => { throw new Error("模拟回读失败"); },
  } }, "buddy/widget-nudge");
  const post = () => route.POST(new Request("https://fixture.invalid", {
    method: "POST", headers: widgetRequest(registered).headers, body: JSON.stringify(invitation),
  }));
  const response = await post();
  assert.equal(response.status, 201);
  assert.equal((await response.json()).snapshot, undefined);
  assert.equal((await post()).status, 200);
  assert.deepEqual(app.calls.pushes, ["b"]);
});

test("主应用仍可查看本人餐照，组件不能继续取得已关闭的照片与地址", async (t) => {
  const app = fixture(t);
  app.photo();
  app.sql.exec("UPDATE bodytrace_meal_photo SET user_id='a'; UPDATE bodytrace_buddy_member SET share_photos=0 WHERE user_id='a'");
  assert.equal((await app.service.getBuddyToday("a", date, noon)).me.meals[0].photos.length, 1);
  const snapshot = await app.snapshot();
  assert.equal(snapshot.me.photosShared, false);
  assert.equal(snapshot.me.meals[0].thumbKeys.length, 0);
  assert.equal(Object.keys(snapshot.thumbnailUrls).length, 0);
});

test("旧登录的删除和迟到 PUT 均不能破坏本人新登录的设备登记", async (t) => {
  const app = fixture(t);
  addSession(app, "a");
  const prior = await register(app, "a", { apnsToken: tokenA });
  app.sql.exec("INSERT INTO bodytrace_session(id,user_id,created_at,expires_at) VALUES('second','a','2002-01-01 00:00:00','2099-01-01 00:00:00')");
  const other = await app.devices.upsertDevicePushToken("a", { ...deviceData, apnsToken: tokenB }, "second");
  assert.equal(await app.devices.authenticateWidgetToken(widgetRequest(prior)), null);
  assert.equal(await app.devices.removeDevicePushToken("a", deviceData.deviceId, "login-a"), 0);
  assert.equal(await app.devices.removeDevicePushToken("a", undefined, "login-a"), 0);
  await assert.rejects(register(app, "a", { apnsToken: tokenA }), { status: 409 });
  assert.equal((await app.devices.authenticateWidgetToken(widgetRequest(other))).sessionId, "second");
  assert.equal(await app.devices.removeDevicePushToken("a", deviceData.deviceId, "second"), 1);
  assert.equal(await app.devices.removeDevicePushToken("a", deviceData.deviceId, "second"), 0);
  assert.equal(await app.devices.authenticateWidgetToken(widgetRequest(other)), null);
});

test("历史无会话行、已删、过期或归属冲突的会话都不能取得组件数据、出站推送或写入邀请", async (t) => {
  for (const change of [
    "UPDATE bodytrace_device_token SET session_id=NULL",
    "DELETE FROM bodytrace_session",
    "UPDATE bodytrace_session SET expires_at='2003-01-01 00:00:00'",
    "UPDATE bodytrace_session SET user_id='b'",
  ]) {
    const app = fixture(t);
    addSession(app, "a");
    const first = await register(app, "a", { apnsToken: tokenA });
    const request = widgetRequest(first);
    const auth = await app.devices.authenticateWidgetToken(request);
    assert.equal(auth.sessionId, "login-a");
    app.sql.exec(change);
    assert.equal(await app.devices.authenticateWidgetToken(request), null);
    const delivered = await app.devices.dispatchApnsToUser("a", {
      expectedLinkId: linkId, priority: 5, pushType: "background", payload: { btType: "buddy_sync" },
    });
    assert.equal(delivered.sentCount, 0);
    await assert.rejects(app.service.sendBuddyNudge("a", invitation, noon, auth), { status: 401 });
    assert.deepEqual(app.calls.pushes, []);
    if (change.includes("session_id=NULL")) {
      const refreshed = await register(app);
      assert.equal(refreshed.hasApnsToken, false);
      assert.equal((await app.devices.authenticateWidgetToken(widgetRequest(refreshed))).sessionId, "login-a");
    }
  }
});

test("查出推送目的后会话过期或设备被复用，发送前最后一次核验阻止投递", async (t) => {
  const app = fixture(t);
  addSession(app, "a");
  await register(app, "a", { apnsToken: tokenA });
  let changed = false;
  app.calls.beforeQuery = (query, sql) => {
    if (changed || !query.includes("left join")) return;
    changed = true;
    sql.exec("DELETE FROM bodytrace_session");
  };
  const summary = await app.devices.dispatchApnsToUser("a", {
    expectedLinkId: linkId, priority: 10, pushType: "alert", payload: { btType: "buddy_nudge" },
  });
  assert.equal(changed, true);
  assert.equal(summary.status, "no_devices");
  assert.deepEqual(app.calls.pushes, []);
});
