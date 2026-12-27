import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import * as orm from "drizzle-orm";
import { drizzle } from "drizzle-orm/mysql-proxy";
import { require as requireTs } from "tsx/cjs/api";
import { loadTs } from "./lib/account-test-db.mjs";

process.env.DATABASE_URL ??= "mysql://unit_test:unit_test@127.0.0.1:3306/bodytrace_unit_test";

const schema = requireTs("../src/db/schema.ts", import.meta.url);
const dateLib = requireTs("../src/lib/date.ts", import.meta.url);
const exportLib = requireTs("../src/lib/export.ts", import.meta.url);
const nutritionLib = requireTs("../src/lib/nutrition.ts", import.meta.url);
const supplementsLib = requireTs("../src/lib/supplements.ts", import.meta.url);
const workoutsLib = requireTs("../src/lib/workouts.ts", import.meta.url);
const goalsService = requireTs("../src/services/goals.ts", import.meta.url);
const { EntitlementError } = requireTs("../src/services/entitlement.ts", import.meta.url);

test.after(async () => {
  if (globalThis.bodytraceMySqlPool?.end) {
    await globalThis.bodytraceMySqlPool.end().catch(() => {});
  }
});

function createExportHarness(t, options = {}) {
  const today = options.today ?? "2026-12-25";
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());

  const tableKeys = [
    "dailyGoal",
    "mealEntry",
    "measurement",
    "supplementIntake",
    "workoutExercise",
    "workoutLog",
  ];
  for (const key of tableKeys) {
    const table = schema[key];
    const cols = Object.values(orm.getTableColumns(table)).map((col) => `"${col.name}"`);
    sqlite.exec(`CREATE TABLE "${orm.getTableName(table)}" (${cols.join(", ")})`);
  }

  const normalizeParam = (value) => {
    if (value === undefined) return null;
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "boolean") return value ? 1 : 0;
    if (value !== null && typeof value === "object" && !(value instanceof Uint8Array)) {
      return JSON.stringify(value);
    }
    return value;
  };

  const tx = drizzle(async (query, params, method) => {
    const plain = query
      .replace(/\s+for (?:update|share)$/i, "")
      .replace(/\s+on duplicate key update[\s\S]*$/i, " on conflict do nothing")
      .replace(/,\s*default(?=[,\s)])/gi, ", null");
    const bound = params.map(normalizeParam);
    const stmt = sqlite.prepare(plain);
    if (method === "execute") {
      const info = stmt.run(...bound);
      return { rows: [{ insertId: info.lastInsertRowid, affectedRows: info.changes }] };
    }
    stmt.setReturnArrays(true);
    return { rows: stmt.all(...bound) };
  });

  let queue = Promise.resolve();
  const transactionOptions = [];
  const transaction = async (run) => {
    sqlite.exec("BEGIN");
    try {
      const res = await run(tx);
      sqlite.exec("COMMIT");
      return res;
    } catch (err) {
      sqlite.exec("ROLLBACK");
      throw err;
    }
  };
  // 只在事务回调中提供查询能力，避免各模块绕过同一个快照读取数据。
  const db = {
    transaction(run, config) {
      transactionOptions.push(config);
      const next = queue.then(() => transaction(run));
      queue = next.catch(() => {});
      return next;
    },
  };

  const state = {
    sessionUserId: options.sessionUserId ?? "user-pro",
    environment: options.environment ?? "Production",
    allowByUserAndEnv: new Map([
      ["user-pro|Production", true],
      ["user-pro|Sandbox", false],
      ["user-sandbox-pro|Production", false],
      ["user-sandbox-pro|Sandbox", true],
      ["user-free|Production", false],
    ]),
  };

  const fakeEntitlement = {
    EntitlementError,
    storeEnvironmentForRequest(request) {
      const envHeader = request.headers.get("X-BodyTrace-App-Transaction");
      if (envHeader === "bad-jws") {
        throw new EntitlementError("商店环境凭据不匹配", "INVALID_APP_TRANSACTION", 400);
      }
      if (envHeader === "sandbox-jws") return "Sandbox";
      return state.environment;
    },
    async getEntitlementSnapshotForUser(userId, env) {
      const allow = state.allowByUserAndEnv.get(`${userId}|${env}`) === true;
      return {
        storeEnvironment: env,
        restoredOriginalTransactionIds: [],
        entitlement: {
          isPro: allow,
          plan: allow ? "pro_yearly" : "free",
          status: allow ? "active" : "none",
          expiresAt: allow ? "2027-12-31T00:00:00.000Z" : null,
          autoRenew: false,
          source: allow ? "apple" : null,
        },
        quotas: {
          vision: { dailyLimit: 50, usedToday: 0, remaining: 50 },
          text: { dailyLimit: 100, usedToday: 0, remaining: 100 },
        },
        limits: {
          maxFreeTrendDays: 30,
          allowDataExport: allow,
          allowProThemes: allow,
        },
        aiConsentGranted: false,
      };
    },
  };

  const fakeDateLib = {
    ...dateLib,
    todayStr: () => today,
  };

  const exportService = loadTs(
    "../src/services/export.ts",
    {
      "drizzle-orm": orm,
      "@/db": { db },
      "@/db/schema": schema,
      "@/lib/date": fakeDateLib,
      "@/lib/export": exportLib,
      "@/lib/nutrition": nutritionLib,
      "@/lib/supplements": supplementsLib,
      "@/lib/workouts": workoutsLib,
      "./entitlement": fakeEntitlement,
      "./goals": goalsService,
    },
    { process, Map, Number, Boolean, String, JSON },
  );

  const fakeApiAuth = {
    async getSession() {
      if (!state.sessionUserId) return null;
      return { user: { id: state.sessionUserId } };
    },
    unauthorized() {
      return Response.json({ error: "未登录" }, { status: 401 });
    },
    invalidBody(error) {
      const first = error.issues?.[0];
      return Response.json(
        { error: first ? `${first.path.join(".")}: ${first.message}` : "参数不合法" },
        { status: 400 },
      );
    },
  };

  const exportRoute = loadTs(
    "../src/app/api/v1/export/route.ts",
    {
      "@/lib/api-auth": fakeApiAuth,
      "@/lib/date": fakeDateLib,
      "@/lib/export": exportLib,
      "@/services/entitlement": fakeEntitlement,
      "@/services/export": exportService,
    },
    { process, URLSearchParams },
  );

  return { sqlite, state, exportService, exportRoute, transactionOptions };
}

test("每次导出都在同一个可重复读的只读事务中查询四类记录", async (t) => {
  const { exportService, transactionOptions } = createExportHarness(t);
  for (const scope of exportLib.EXPORT_SCOPES) {
    const payload = await exportService.getJournalExportData("user-pro", { scope }, "Production");
    assert.equal(payload.scope, scope);
    assert.equal(transactionOptions.length, 1);
    const config = transactionOptions.pop();
    assert.equal(config?.isolationLevel, "repeatable read");
    assert.equal(config?.accessMode, "read only");
  }
});

test("导出查询参数校验：支持 all / 90d / 30d / day，拦截未来日期、多余参数、重复参数及非 day 传 date", () => {
  const today = "2026-12-25";
  const parse = (qs) => exportLib.parseExportSearchParams(new URLSearchParams(qs), today);

  assert.deepEqual(parse("").data, { scope: "30d" });
  assert.deepEqual(parse("scope=all").data, { scope: "all" });
  assert.deepEqual(parse("scope=90d").data, { scope: "90d" });
  assert.deepEqual(parse("scope=day&date=2026-12-20").data, { scope: "day", date: "2026-12-20" });
  assert.deepEqual(parse("scope=day").data, { scope: "day" });

  assert.deepEqual(exportLib.resolveExportDateWindow("all", today), { from: null, to: today });
  assert.deepEqual(exportLib.resolveExportDateWindow("30d", today), { from: "2026-11-26", to: today });
  assert.deepEqual(exportLib.resolveExportDateWindow("90d", today), { from: "2026-09-27", to: today });
  assert.deepEqual(exportLib.resolveExportDateWindow("day", today, "2026-12-20"), {
    from: "2026-12-20",
    to: "2026-12-20",
  });

  for (const invalid of [
    "scope=7d",
    "scope=day&date=2026-12-26",
    "scope=day&date=2026-02-29",
    "scope=30d&date=2026-12-20",
    "scope=all&extra=1",
    "scope=all&scope=30d",
  ]) {
    assert.equal(parse(invalid).success, false, `应当拒绝参数: ${invalid}`);
  }
});

test("GET /api/v1/export 权限门控：未登录 401、免费账号 403、沙盒与正式环境权益严格隔离", async (t) => {
  const { state, exportRoute } = createExportHarness(t);

  state.sessionUserId = null;
  const unauth = await exportRoute.GET(new Request("https://bodytrace.example.com/api/v1/export"));
  assert.equal(unauth.status, 401);
  assert.equal(unauth.headers.get("Cache-Control"), "private, no-store");

  state.sessionUserId = "user-free";
  const denied = await exportRoute.GET(new Request("https://bodytrace.example.com/api/v1/export"));
  assert.equal(denied.status, 403);
  assert.equal(denied.headers.get("Cache-Control"), "private, no-store");
  assert.equal((await denied.json()).code, "PRO_EXPORT_REQUIRED");

  // 正式环境 Pro 用户在沙盒请求头下无沙盒订单时返回 403，不混用正式账本
  state.sessionUserId = "user-pro";
  const sandboxDenied = await exportRoute.GET(
    new Request("https://bodytrace.example.com/api/v1/export", {
      headers: { "X-BodyTrace-App-Transaction": "sandbox-jws" },
    }),
  );
  assert.equal(sandboxDenied.status, 403);

  // 沙盒 Pro 用户携带有效沙盒凭据时返回 200 且回显 storeEnvironment=Sandbox
  state.sessionUserId = "user-sandbox-pro";
  const sandboxOk = await exportRoute.GET(
    new Request("https://bodytrace.example.com/api/v1/export?scope=all", {
      headers: { "X-BodyTrace-App-Transaction": "sandbox-jws" },
    }),
  );
  assert.equal(sandboxOk.status, 200);
  const sandboxBody = await sandboxOk.json();
  assert.equal(sandboxBody.storeEnvironment, "Sandbox");

  const badProof = await exportRoute.GET(
    new Request("https://bodytrace.example.com/api/v1/export", {
      headers: { "X-BodyTrace-App-Transaction": "bad-jws" },
    }),
  );
  assert.equal(badProof.status, 400);
});

test("GET /api/v1/export 数据完整性：隔离账号与软删除行、精准切分时间窗、保留动作改名/已删快照与自重 0kg", async (t) => {
  const { sqlite, exportRoute } = createExportHarness(t, { today: "2026-12-25" });

  sqlite.exec(`
    INSERT INTO bodytrace_daily_goal(user_id, calories, protein, carbs, fat, updated_at)
      VALUES ('user-pro', 1850, 130, 190, 55, '2026-12-01 00:00:00.000');

    INSERT INTO bodytrace_meal_entry(id, user_id, date, meal_type, meal_time, food_id, reference_code, name, grams, calories, protein, carbs, fat, created_at)
      VALUES
        ('m-today-dinner', 'user-pro', '2026-12-25', 'dinner', '18:40', null, null, '三文鱼', 150, 312, 30, 0, 20, '2026-12-25 10:40:00.000'),
        ('m-today-bf', 'user-pro', '2026-12-25', 'breakfast', '08:10', null, '08-1-101', '全麦吐司', 80, 196, 7.2, 36.5, 2.1, '2026-12-25 00:10:00.000'),
        ('m-60d', 'user-pro', '2026-10-20', 'lunch', '12:15', null, null, '牛肉面', 400, 464, 20, 65.6, 12.8, '2026-10-20 04:15:00.000'),
        ('m-200d', 'user-pro', '2026-05-01', 'breakfast', null, null, null, '燕麦粥', 250, 180, 6, 32, 3, '2026-05-01 00:30:00.000'),
        ('m-other', 'user-other', '2026-12-25', 'lunch', '12:00', null, null, '他人记录', 100, 200, 10, 20, 5, '2026-12-25 04:00:00.000');

    INSERT INTO bodytrace_measurement(id, user_id, kind, date, time, time_zone, value, systolic, diastolic, period, note, request_id, version, created_at, updated_at, deleted_at)
      VALUES
        ('ms-today-w', 'user-pro', 'weight', '2026-12-25', '07:45', 'Asia/Shanghai', '68.40', null, null, null, '晨起', 'req-1', 1, '2026-12-25 00:00:00.000', '2026-12-25 00:00:00.000', null),
        ('ms-60d-bp', 'user-pro', 'bloodPressure', '2026-10-20', '21:30', 'Asia/Shanghai', null, 118, 76, 'evening', '睡前', 'req-2', 1, '2026-10-20 13:30:00.000', '2026-10-20 13:30:00.000', null),
        ('ms-deleted', 'user-pro', 'weight', '2026-12-25', '08:00', 'Asia/Shanghai', '69.00', null, null, null, null, 'req-3', 2, '2026-12-25 00:05:00.000', '2026-12-25 00:06:00.000', '2026-12-25 00:06:00.000'),
        ('ms-other', 'user-other', 'weight', '2026-12-25', '07:00', 'Asia/Shanghai', '75.00', null, null, null, null, 'req-4', 1, '2026-12-25 00:00:00.000', '2026-12-25 00:00:00.000', null);

    INSERT INTO bodytrace_supplement_intake(id, user_id, supplement_id, date, slot, taken_time, time_zone, name, quantity, unit, spec, note, is_adhoc, request_id, version, created_at, updated_at, deleted_at)
      VALUES
        ('sp-today', 'user-pro', null, '2026-12-25', 'breakfast', '08:20', 'Asia/Shanghai', '深海鱼油', '2.00', '粒', '1000mg', null, 0, 'sreq-1', 1, '2026-12-25 00:20:00.000', '2026-12-25 00:20:00.000', null),
        ('sp-200d', 'user-pro', null, '2026-05-01', 'bedtime', '22:30', 'Asia/Shanghai', '甘氨酸镁', '1.50', '粒', '200mg', '助眠', 1, 'sreq-2', 1, '2026-05-01 14:30:00.000', '2026-05-01 14:30:00.000', null),
        ('sp-deleted', 'user-pro', null, '2026-12-25', 'lunch', '12:30', 'Asia/Shanghai', '已删补剂', '1.00', '片', null, null, 0, 'sreq-3', 2, '2026-12-25 04:30:00.000', '2026-12-25 04:31:00.000', '2026-12-25 04:31:00.000');

    INSERT INTO bodytrace_workout_exercise(id, user_id, name, note, mode, status, sort_order, created_at, updated_at)
      VALUES
        ('ex-pullup', 'user-pro', '自重引体向上（宽握）', null, 'sets', 'active', 0, '2026-01-01 00:00:00.000', '2026-12-01 00:00:00.000'),
        ('ex-yoga', 'user-pro', '晨间流瑜伽', '身心柔韧', 'duration', 'active', 1, '2026-01-02 00:00:00.000', '2026-12-01 00:00:00.000');

    INSERT INTO bodytrace_workout_log(id, user_id, exercise_id, date, series_id, create_payload_hash, time_zone, exercise_name, mode, sets, set_count, total_reps, max_weight_kg, total_volume_kg, duration_minutes, intensity, calories_kcal, note, request_id, version, created_at, updated_at, deleted_at)
      VALUES
        ('wk-today', 'user-pro', 'ex-pullup', '2026-12-25', 'ex-pullup', 'h1', 'Asia/Shanghai', '旧动作名', 'sets', '[{"weightKg":0,"reps":10},{"weightKg":0,"reps":8}]', 2, 18, '0.00', '0.00', null, null, 110, '全程自重', 'wreq-1', 1, '2026-12-25 09:00:00.000', '2026-12-25 09:00:00.000', null),
        ('wk-today-yoga', 'user-pro', 'ex-yoga', '2026-12-25', 'ex-yoga', 'h4', 'Asia/Shanghai', '晨间流瑜伽', 'duration', '[]', 0, 0, '0.00', '0.00', 45, 'easy', 165, '舒展肩背', 'wreq-4', 1, '2026-12-25 09:30:00.000', '2026-12-25 09:30:00.000', null),
        ('wk-200d-orphan', 'user-pro', null, '2026-05-01', 'ex-old', 'h2', 'Asia/Shanghai', '杠铃深蹲', 'sets', '[{"weightKg":80,"reps":5}]', 1, 5, '80.00', '400.00', null, null, null, null, 'wreq-2', 1, '2026-05-01 09:00:00.000', '2026-05-01 09:00:00.000', null),
        ('wk-deleted', 'user-pro', 'ex-pullup', '2026-12-24', 'ex-pullup', 'h3', 'Asia/Shanghai', '旧动作名', 'sets', '[{"weightKg":0,"reps":6}]', 1, 6, '0.00', '0.00', null, null, null, null, 'wreq-3', 2, '2026-12-24 09:00:00.000', '2026-12-24 09:01:00.000', '2026-12-24 09:01:00.000');
  `);

  // 1. 全量导出（scope=all）覆盖 200 天前的历史记录
  const allRes = await exportRoute.GET(new Request("https://bodytrace.example.com/api/v1/export?scope=all"));
  assert.equal(allRes.status, 200);
  const allData = await allRes.json();
  assert.equal(allData.from, null);
  assert.equal(allData.to, "2026-12-25");
  assert.deepEqual(allData.goals, { calories: 1850, protein: 130, carbs: 190, fat: 55 });
  assert.deepEqual(
    allData.meals.map((m) => m.id),
    ["m-today-bf", "m-today-dinner", "m-60d", "m-200d"],
  );
  assert.deepEqual(
    allData.measurements.map((m) => m.id),
    ["ms-today-w", "ms-60d-bp"],
  );
  assert.deepEqual(
    allData.supplementIntakes.map((s) => s.id),
    ["sp-today", "sp-200d"],
  );
  assert.deepEqual(
    allData.workoutLogs.map((w) => [w.id, w.exerciseName, w.mode, w.totalVolumeKg, w.durationMinutes, w.intensity, w.caloriesKcal]),
    [
      ["wk-today", "自重引体向上（宽握）", "sets", 0, null, null, 110],
      ["wk-today-yoga", "晨间流瑜伽", "duration", 0, 45, "easy", 165],
      ["wk-200d-orphan", "杠铃深蹲", "sets", 400, null, null, null],
    ],
  );

  // 2. 近 90 天导出（scope=90d）：包含 60 天前记录，排除 200 天前记录
  const d90Res = await exportRoute.GET(new Request("https://bodytrace.example.com/api/v1/export?scope=90d"));
  const d90Data = await d90Res.json();
  assert.equal(d90Data.from, "2026-09-27");
  assert.deepEqual(
    d90Data.meals.map((m) => m.id),
    ["m-today-bf", "m-today-dinner", "m-60d"],
  );
  assert.equal(d90Data.supplementIntakes.length, 1);
  assert.equal(d90Data.workoutLogs.length, 2);

  // 3. 近 30 天导出（默认 scope=30d）：排除 60 天前记录
  const d30Res = await exportRoute.GET(new Request("https://bodytrace.example.com/api/v1/export"));
  const d30Data = await d30Res.json();
  assert.equal(d30Data.scope, "30d");
  assert.equal(d30Data.from, "2026-11-26");
  assert.deepEqual(
    d30Data.meals.map((m) => m.id),
    ["m-today-bf", "m-today-dinner"],
  );
  assert.deepEqual(
    d30Data.measurements.map((m) => m.id),
    ["ms-today-w"],
  );
  assert.equal(d30Data.workoutLogs.length, 2);

  // 4. 指定单日导出（scope=day&date=2026-10-20）
  const dayRes = await exportRoute.GET(
    new Request("https://bodytrace.example.com/api/v1/export?scope=day&date=2026-10-20"),
  );
  const dayData = await dayRes.json();
  assert.equal(dayData.from, "2026-10-20");
  assert.equal(dayData.to, "2026-10-20");
  assert.deepEqual(
    dayData.meals.map((m) => m.id),
    ["m-60d"],
  );
  assert.deepEqual(
    dayData.measurements.map((m) => m.id),
    ["ms-60d-bp"],
  );
  assert.equal(dayData.supplementIntakes.length, 0);
  assert.equal(dayData.workoutLogs.length, 0);
});
