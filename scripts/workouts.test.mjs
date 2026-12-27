import { require as requireTs } from "tsx/cjs/api";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import * as orm from "drizzle-orm";
import * as mysqlCore from "drizzle-orm/mysql-core";
import { drizzle } from "drizzle-orm/mysql-proxy";
import { loadTs } from "./lib/account-test-db.mjs";

process.env.DATABASE_URL ??= "mysql://unit_test:unit_test@127.0.0.1:3306/bodytrace_unit_test";

const schema = requireTs("../src/db/schema.ts", import.meta.url);
const dateLib = requireTs("../src/lib/date.ts", import.meta.url);
const workoutsLib = requireTs("../src/lib/workouts.ts", import.meta.url);
const {
  buildWeekSummary,
  computeExerciseComparisons,
  computeWorkoutMetrics,
  formatSetsCompact,
  formatWeekRangeCn,
  getWeekRange,
  summarizeWorkoutDays,
  workoutExerciseCreateSchema,
  workoutExercisePatchSchema,
  workoutExerciseReorderSchema,
  workoutLogSchemas,
} = workoutsLib;

test.after(async () => {
  if (globalThis.bodytraceMySqlPool?.end) {
    await globalThis.bodytraceMySqlPool.end().catch(() => {});
  }
});

const logSchemas = workoutLogSchemas("2026-12-01");

test("单次总容量、最大重量与总次数计算支持 0.25/1.25 kg 小片精度", () => {
  const metrics = computeWorkoutMetrics([
    { weightKg: 62.5, reps: 8 },
    { weightKg: 62.5, reps: 8 },
    { weightKg: 61.25, reps: 7 },
    { weightKg: 60, reps: 6 },
  ]);
  // 500 + 500 + 428.75 + 360 = 1788.75
  assert.deepEqual(metrics, {
    setCount: 4,
    totalReps: 29,
    maxWeightKg: 62.5,
    totalVolumeKg: 1788.75,
  });
  assert.equal(
    formatSetsCompact([
      { weightKg: 62.5, reps: 8 },
      { weightKg: 60, reps: 7 },
    ]),
    "62.5×8 · 60×7",
  );
});

test("同一动作对比按日期正序计算，首次不标新高，后续仅严格超过此前最高时标新高", () => {
  // 故意乱序输入（模拟后期补录历史日期）
  const map = computeExerciseComparisons([
    {
      id: "log-3",
      date: "2026-11-28",
      createdAt: "2026-11-28T12:00:00.000Z",
      totalVolumeKg: 1800, // 持平 log-2 容量，不应标容量新高；重量新高 65 > 62.5
      maxWeightKg: 65,
      totalReps: 28,
      setCount: 4,
    },
    {
      id: "log-1",
      date: "2026-11-14",
      createdAt: "2026-11-14T12:00:00.000Z",
      totalVolumeKg: 1500,
      maxWeightKg: 60,
      totalReps: 25,
      setCount: 3,
    },
    {
      id: "log-4",
      date: "2026-12-01",
      createdAt: "2026-12-01T12:00:00.000Z",
      totalVolumeKg: 1710, // 回落
      maxWeightKg: 60,
      totalReps: 28,
      setCount: 4,
    },
    {
      id: "log-2",
      date: "2026-11-21",
      createdAt: "2026-11-21T12:00:00.000Z",
      totalVolumeKg: 1800, // +300 (+20%), 容量新高且重量新高 62.5 > 60
      maxWeightKg: 62.5,
      totalReps: 30,
      setCount: 4,
    },
  ]);

  const c1 = map.get("log-1");
  assert.equal(c1.isFirstRecord, true);
  assert.equal(c1.isVolumePr, false);
  assert.equal(c1.isMaxWeightPr, false);
  assert.equal(c1.volumeDeltaKg, null);

  const c2 = map.get("log-2");
  assert.equal(c2.isFirstRecord, false);
  assert.equal(c2.previousDate, "2026-11-14");
  assert.equal(c2.volumeDeltaKg, 300);
  assert.equal(c2.volumeDeltaPct, 20);
  assert.equal(c2.maxWeightDeltaKg, 2.5);
  assert.equal(c2.repsDelta, 5);
  assert.equal(c2.setCountDelta, 1);
  assert.equal(c2.isVolumePr, true);
  assert.equal(c2.isMaxWeightPr, true);

  const c3 = map.get("log-3");
  assert.equal(c3.previousDate, "2026-11-21");
  assert.equal(c3.volumeDeltaKg, 0);
  assert.equal(c3.volumeDeltaPct, 0);
  assert.equal(c3.maxWeightDeltaKg, 2.5);
  assert.equal(c3.isVolumePr, false); // 平纪录不算新高
  assert.equal(c3.isMaxWeightPr, true);

  const c4 = map.get("log-4");
  assert.equal(c4.previousDate, "2026-11-28");
  assert.equal(c4.volumeDeltaKg, -90);
  assert.equal(c4.volumeDeltaPct, -5);
  assert.equal(c4.maxWeightDeltaKg, -5);
  assert.equal(c4.isVolumePr, false);
  assert.equal(c4.isMaxWeightPr, false);
});

test("自然周（周一至周日）边界正确处理跨月、跨年与周日日期", () => {
  // 2026-12-01 是周二 -> 周一 2026-11-30 ~ 周日 2026-12-06（跨月）
  assert.deepEqual(getWeekRange("2026-12-01"), {
    weekStart: "2026-11-30",
    weekEnd: "2026-12-06",
  });
  assert.equal(formatWeekRangeCn("2026-11-30", "2026-12-06"), "11月30日 – 12月6日");

  // 2026-12-06 是周日 -> 仍属于 2026-11-30 ~ 2026-12-06
  assert.deepEqual(getWeekRange("2026-12-06"), {
    weekStart: "2026-11-30",
    weekEnd: "2026-12-06",
  });

  // 2026-01-01 是周四 -> 跨年周 2025-12-29 ~ 2026-01-04
  assert.deepEqual(getWeekRange("2026-01-01"), {
    weekStart: "2025-12-29",
    weekEnd: "2026-01-04",
  });
  assert.equal(
    formatWeekRangeCn("2025-12-29", "2026-01-04"),
    "2025年12月29日 – 2026年1月4日",
  );
});

test("周汇总与近 15 天每日摘要正确去重训练天数并累计组数、容量与新高", () => {
  const entries = [
    {
      date: "2026-11-30",
      setCount: 4,
      totalVolumeKg: 1600,
      comparison: { isVolumePr: true, isMaxWeightPr: false },
    },
    {
      date: "2026-11-30",
      setCount: 3,
      totalVolumeKg: 900.5,
      comparison: { isVolumePr: false, isMaxWeightPr: false },
    },
    {
      date: "2026-12-01",
      setCount: 4,
      totalVolumeKg: 2100.25,
      comparison: { isVolumePr: true, isMaxWeightPr: true },
    },
  ];

  const summary = buildWeekSummary("2026-11-30", "2026-12-06", entries);
  assert.deepEqual(summary, {
    weekStart: "2026-11-30",
    weekEnd: "2026-12-06",
    trainingDays: 2,
    exerciseCheckins: 3,
    setsCheckins: 3,
    durationCheckins: 0,
    totalSets: 11,
    totalVolumeKg: 4600.75,
    totalDurationMinutes: 0,
    totalCaloriesKcal: null,
    prCount: 2,
  });

  const days = summarizeWorkoutDays(["2026-11-29", "2026-11-30", "2026-12-01"], entries);
  assert.deepEqual(days, [
    { date: "2026-11-29", exerciseCount: 0, totalSets: 0, totalVolumeKg: 0, totalDurationMinutes: 0, totalCaloriesKcal: null },
    { date: "2026-11-30", exerciseCount: 2, totalSets: 7, totalVolumeKg: 2500.5, totalDurationMinutes: 0, totalCaloriesKcal: null },
    { date: "2026-12-01", exerciseCount: 1, totalSets: 4, totalVolumeKg: 2100.25, totalDurationMinutes: 0, totalCaloriesKcal: null },
  ]);
});

test("动作与逐组打卡校验拒绝未来日期、非法日历日、超范围重量/次数与多余字段", () => {
  assert.equal(workoutExerciseCreateSchema.safeParse({ name: "   " }).success, false);
  assert.equal(
    workoutExerciseCreateSchema.safeParse({ name: "杠铃卧推", extra: 1 }).success,
    false,
  );
  assert.equal(workoutExercisePatchSchema.safeParse({}).success, false);
  assert.equal(
    workoutExerciseReorderSchema.safeParse({
      exerciseIds: [
        "11111111-1111-4111-8111-111111111111",
        "11111111-1111-4111-8111-111111111111",
      ],
    }).success,
    false,
  );

  const validLog = {
    requestId: "11111111-1111-4111-8111-111111111111",
    log: {
      exerciseId: "22222222-2222-4222-8222-222222222222",
      date: "2026-12-01",
      sets: [{ weightKg: 62.5, reps: 8 }],
      note: "状态不错",
    },
  };
  assert.equal(logSchemas.create.safeParse(validLog).success, true);
  for (const weightKg of [1e-9, 0.009999999999, 12.000000001]) {
    const log = { ...validLog.log, sets: [{ weightKg, reps: 8 }] };
    assert.equal(logSchemas.create.safeParse({ ...validLog, log }).success, false);
    assert.equal(logSchemas.update.safeParse({ version: 1, log: { sets: log.sets } }).success, false);
  }
  const minimum = { ...validLog.log, sets: [{ weightKg: 0, reps: 1 }] };
  assert.equal(logSchemas.create.parse({ ...validLog, log: minimum }).log.sets[0].weightKg, 0);
  const minimumWeighted = { ...validLog.log, sets: [{ weightKg: 0.01, reps: 1 }] };
  assert.equal(
    logSchemas.create.parse({ ...validLog, log: minimumWeighted }).log.sets[0].weightKg,
    0.01,
  );
  // 规范化 -0 为 0
  assert.equal(
    Object.is(
      logSchemas.create.parse({
        ...validLog,
        log: { ...validLog.log, sets: [{ weightKg: -0, reps: 10 }] },
      }).log.sets[0].weightKg,
      0,
    ),
    true,
  );

  // 未来日期
  assert.equal(
    logSchemas.create.safeParse({
      ...validLog,
      log: { ...validLog.log, date: "2026-12-02" },
    }).success,
    false,
  );
  // 溢出日期
  assert.equal(
    logSchemas.create.safeParse({
      ...validLog,
      log: { ...validLog.log, date: "2026-02-30" },
    }).success,
    false,
  );
  // 负重量 / 三位小数 / 次数非整数 / 空组数组
  assert.equal(
    logSchemas.create.safeParse({
      ...validLog,
      log: { ...validLog.log, sets: [{ weightKg: -0.01, reps: 8 }] },
    }).success,
    false,
  );
  assert.equal(
    logSchemas.create.safeParse({
      ...validLog,
      log: { ...validLog.log, sets: [{ weightKg: -1, reps: 8 }] },
    }).success,
    false,
  );
  assert.equal(
    logSchemas.create.safeParse({
      ...validLog,
      log: { ...validLog.log, sets: [{ weightKg: 62.555, reps: 8 }] },
    }).success,
    false,
  );
  assert.equal(
    logSchemas.create.safeParse({
      ...validLog,
      log: { ...validLog.log, sets: [{ weightKg: 60, reps: 8.5 }] },
    }).success,
    false,
  );
  assert.equal(
    logSchemas.create.safeParse({
      ...validLog,
      log: { ...validLog.log, sets: [] },
    }).success,
    false,
  );
});

test("0 kg 自重训练：容量为 0 不除零、不误报重量/容量新高，进阶负重正常计算", () => {
  const bwSets = [
    { weightKg: 0, reps: 10 },
    { weightKg: 0, reps: 10 },
    { weightKg: 0, reps: 8 },
  ];
  assert.deepEqual(computeWorkoutMetrics(bwSets), {
    setCount: 3,
    totalReps: 28,
    maxWeightKg: 0,
    totalVolumeKg: 0,
  });
  assert.equal(formatSetsCompact(bwSets), "自重×10 · 自重×10 · 自重×8");
  assert.equal(
    formatSetsCompact([
      { weightKg: 0, reps: 12 },
      { weightKg: 10, reps: 8 },
    ]),
    "自重×12 · 10×8",
  );

  const cmpMap = computeExerciseComparisons([
    {
      id: "bw-1",
      date: "2026-11-20",
      createdAt: "2026-11-20T10:00:00.000Z",
      totalVolumeKg: 0,
      maxWeightKg: 0,
      totalReps: 24,
      setCount: 3,
    },
    {
      id: "bw-2",
      date: "2026-11-24",
      createdAt: "2026-11-24T10:00:00.000Z",
      totalVolumeKg: 0,
      maxWeightKg: 0,
      totalReps: 30,
      setCount: 3,
    },
    {
      id: "bw-3",
      date: "2026-11-28",
      createdAt: "2026-11-28T10:00:00.000Z",
      totalVolumeKg: 120,
      maxWeightKg: 5,
      totalReps: 24,
      setCount: 3,
    },
  ]);

  const c1 = cmpMap.get("bw-1");
  assert.equal(c1.isFirstRecord, true);
  assert.equal(c1.isVolumePr, false);
  assert.equal(c1.isMaxWeightPr, false);

  const c2 = cmpMap.get("bw-2");
  assert.equal(c2.isFirstRecord, false);
  assert.equal(c2.volumeDeltaKg, 0);
  assert.equal(c2.volumeDeltaPct, null); // 防除以 0
  assert.equal(c2.maxWeightDeltaKg, 0);
  assert.equal(c2.repsDelta, 6);
  assert.equal(c2.isVolumePr, false);
  assert.equal(c2.isMaxWeightPr, false);

  const c3 = cmpMap.get("bw-3");
  assert.equal(c3.volumeDeltaKg, 120);
  assert.equal(c3.volumeDeltaPct, null); // 上次为 0 kg 时不除零
  assert.equal(c3.maxWeightDeltaKg, 5);
  assert.equal(c3.isVolumePr, true);
  assert.equal(c3.isMaxWeightPr, true);
});

test("按时长模式、可选消耗热量与一步直记校验边界及对比汇总", () => {
  // 创建项目支持 mode，省略默认为 sets
  assert.equal(workoutExerciseCreateSchema.parse({ name: "杠铃卧推" }).mode, "sets");
  assert.equal(workoutExerciseCreateSchema.parse({ name: "流瑜伽", mode: "duration" }).mode, "duration");
  assert.equal(workoutExerciseCreateSchema.safeParse({ name: "流瑜伽", mode: "cardio" }).success, false);

  // 按时长打卡：正常、可选热量与体感
  const durationLog = logSchemas.create.parse({
    requestId: "11111111-1111-4111-8111-111111111111",
    log: {
      quickExercise: { name: "阴瑜伽", mode: "duration", note: "深度放松" },
      date: "2026-12-01",
      durationMinutes: 45,
      intensity: "easy",
      caloriesKcal: 160,
      note: "呼吸平稳",
    },
  });
  assert.equal(durationLog.log.mode, "duration");
  assert.deepEqual(durationLog.log.sets, []);
  assert.equal(durationLog.log.durationMinutes, 45);
  assert.equal(durationLog.log.intensity, "easy");
  assert.equal(durationLog.log.caloriesKcal, 160);

  // 省略 mode 且携带 sets: [] 与 durationMinutes 应按 OpenAPI 契约解析为 duration
  const omittedModeDuration = logSchemas.create.parse({
    requestId: "11111111-1111-4111-8111-111111111111",
    log: {
      exerciseId: "22222222-2222-4222-8222-222222222222",
      date: "2026-12-01",
      sets: [],
      durationMinutes: 30,
    },
  });
  assert.equal(omittedModeDuration.log.mode, "duration");
  assert.equal(omittedModeDuration.log.durationMinutes, 30);
  const omittedModeDurationUpdate = logSchemas.update.parse({
    version: 1,
    log: { sets: [], durationMinutes: 35 },
  });
  assert.equal(omittedModeDurationUpdate.log.mode, "duration");
  assert.equal(omittedModeDurationUpdate.log.durationMinutes, 35);

  // 边界拒绝：时长越界/小数、热量 0/负/超 5000、跨模式混传、同时传 exerciseId 与 quickExercise
  for (const invalidLog of [
    { exerciseId: "22222222-2222-4222-8222-222222222222", quickExercise: { name: "阴瑜伽", mode: "duration" }, date: "2026-12-01", durationMinutes: 30 },
    { date: "2026-12-01", mode: "duration", durationMinutes: 30 },
    { exerciseId: "22222222-2222-4222-8222-222222222222", date: "2026-12-01", mode: "duration", durationMinutes: 0 },
    { exerciseId: "22222222-2222-4222-8222-222222222222", date: "2026-12-01", mode: "duration", durationMinutes: 601 },
    { exerciseId: "22222222-2222-4222-8222-222222222222", date: "2026-12-01", mode: "duration", durationMinutes: 30.5 },
    { exerciseId: "22222222-2222-4222-8222-222222222222", date: "2026-12-01", mode: "duration", durationMinutes: 30, sets: [{ weightKg: 10, reps: 10 }] },
    { exerciseId: "22222222-2222-4222-8222-222222222222", date: "2026-12-01", mode: "sets", sets: [{ weightKg: 10, reps: 10 }], durationMinutes: 30 },
    { exerciseId: "22222222-2222-4222-8222-222222222222", date: "2026-12-01", mode: "sets", sets: [{ weightKg: 10, reps: 10 }], intensity: "easy" },
    { exerciseId: "22222222-2222-4222-8222-222222222222", date: "2026-12-01", mode: "duration", durationMinutes: 30, caloriesKcal: 0 },
    { exerciseId: "22222222-2222-4222-8222-222222222222", date: "2026-12-01", mode: "duration", durationMinutes: 30, caloriesKcal: 5001 },
    { exerciseId: "22222222-2222-4222-8222-222222222222", date: "2026-12-01", mode: "duration", durationMinutes: 30, caloriesKcal: 120.5 },
    { quickExercise: { name: "流瑜伽", mode: "duration" }, mode: "sets", date: "2026-12-01", sets: [{ weightKg: 10, reps: 10 }] },
  ]) {
    assert.equal(
      logSchemas.create.safeParse({
        requestId: "11111111-1111-4111-8111-111111111111",
        log: invalidLog,
      }).success,
      false,
      `应当拒绝非法打卡载荷: ${JSON.stringify(invalidLog)}`,
    );
  }

  // 更新载荷保留 caloriesKcal 的 undefined vs null 语义
  const legacyUpdate = logSchemas.update.parse({ version: 1, log: { sets: [{ weightKg: 60, reps: 8 }] } });
  assert.equal(legacyUpdate.log.mode, "sets");
  assert.equal(legacyUpdate.log.caloriesKcal, undefined);
  const clearCalUpdate = logSchemas.update.parse({
    version: 1,
    log: { mode: "duration", durationMinutes: 40, intensity: null, caloriesKcal: null, note: null },
  });
  assert.equal(clearCalUpdate.log.caloriesKcal, null);

  // 时长对比与混合周汇总（不污染力量 PR）
  const yogaCmp = computeExerciseComparisons([
    { id: "y1", date: "2026-11-28", createdAt: "2026-11-28T09:00:00.000Z", mode: "duration", setCount: 0, totalReps: 0, maxWeightKg: 0, totalVolumeKg: 0, durationMinutes: 30, caloriesKcal: 120 },
    { id: "y2", date: "2026-11-30", createdAt: "2026-11-30T09:00:00.000Z", mode: "duration", setCount: 0, totalReps: 0, maxWeightKg: 0, totalVolumeKg: 0, durationMinutes: 45, caloriesKcal: 180 },
    { id: "y3", date: "2026-12-01", createdAt: "2026-12-01T09:00:00.000Z", mode: "duration", setCount: 0, totalReps: 0, maxWeightKg: 0, totalVolumeKg: 0, durationMinutes: 45, caloriesKcal: null },
  ]);
  assert.equal(yogaCmp.get("y1").isFirstRecord, true);
  assert.equal(yogaCmp.get("y2").durationDeltaMinutes, 15);
  assert.equal(yogaCmp.get("y2").isDurationPr, true);
  assert.equal(yogaCmp.get("y2").isVolumePr, false);
  assert.equal(yogaCmp.get("y2").caloriesDeltaKcal, 60);
  assert.equal(yogaCmp.get("y3").durationDeltaMinutes, 0);
  assert.equal(yogaCmp.get("y3").isDurationPr, false);
  assert.equal(yogaCmp.get("y3").caloriesDeltaKcal, null);

  const mixedWeek = buildWeekSummary("2026-11-30", "2026-12-06", [
    { date: "2026-11-30", mode: "duration", setCount: 0, totalVolumeKg: 0, durationMinutes: 45, caloriesKcal: 180, comparison: yogaCmp.get("y2") },
    { date: "2026-11-30", mode: "sets", setCount: 3, totalVolumeKg: 1500, durationMinutes: null, caloriesKcal: 120, comparison: { isVolumePr: true, isMaxWeightPr: false } },
    { date: "2026-12-01", mode: "duration", setCount: 0, totalVolumeKg: 0, durationMinutes: 30, caloriesKcal: null, comparison: yogaCmp.get("y3") },
  ]);
  assert.deepEqual(mixedWeek, {
    weekStart: "2026-11-30",
    weekEnd: "2026-12-06",
    trainingDays: 2,
    exerciseCheckins: 3,
    setsCheckins: 1,
    durationCheckins: 2,
    totalSets: 3,
    totalVolumeKg: 1500,
    totalDurationMinutes: 75,
    totalCaloriesKcal: 300,
    prCount: 1,
  });
});

function createWorkoutServiceHarness(t, today = "2026-12-27") {
  const sqlite = new DatabaseSync(":memory:");
  t.after(() => sqlite.close());

  for (const key of ["user", "workoutExercise", "workoutExerciseCreateRequest", "workoutLog"]) {
    const table = schema[key];
    const cols = Object.values(orm.getTableColumns(table)).map((col) => `"${col.name}"`);
    sqlite.exec(`CREATE TABLE "${orm.getTableName(table)}" (${cols.join(", ")})`);
  }
  sqlite.exec(`INSERT INTO "bodytrace_user" ("id", "name", "email", "email_verified", "created_at", "updated_at") VALUES ('u-1', '测试用户', 'u1@example.com', 1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`);

  const normalizeParam = (value) => {
    if (value === undefined) return null;
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "boolean") return value ? 1 : 0;
    if (value !== null && typeof value === "object" && !(value instanceof Uint8Array)) {
      return JSON.stringify(value);
    }
    return value;
  };

  const runProxy = async (query, params, method) => {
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
    const rawRows = stmt.all(...bound);
    return {
      rows: rawRows.map((row) => row.map((v) => v)),
    };
  };

  const proxyDb = drizzle(runProxy);
  const db = {
    select: proxyDb.select.bind(proxyDb),
    insert: proxyDb.insert.bind(proxyDb),
    update: proxyDb.update.bind(proxyDb),
    delete: proxyDb.delete.bind(proxyDb),
    async transaction(fn) {
      sqlite.exec("BEGIN");
      try {
        const res = await fn(proxyDb);
        sqlite.exec("COMMIT");
        return res;
      } catch (err) {
        sqlite.exec("ROLLBACK");
        throw err;
      }
    },
  };

  // 为 SQLite 自动回填 created_at / updated_at（MySQL 依赖列默认值）
  const wrapTableTimestamps = () => {
    const origInsert = proxyDb.insert.bind(proxyDb);
    proxyDb.insert = (table) => {
      const builder = origInsert(table);
      const origValues = builder.values.bind(builder);
      builder.values = (vals) => {
        const now = new Date();
        const patchOne = (row) => {
          if (!row || typeof row !== "object") return row;
          const next = { ...row };
          if (table === schema.workoutExercise || table === schema.workoutLog) {
            if (!next.createdAt) next.createdAt = now;
            if (!next.updatedAt) next.updatedAt = now;
          }
          return next;
        };
        return origValues(Array.isArray(vals) ? vals.map(patchOne) : patchOne(vals));
      };
      return builder;
    };
  };
  wrapTableTimestamps();

  const service = loadTs(
    "../src/services/workouts.ts",
    {
      "node:crypto": { createHash, randomUUID },
      "drizzle-orm": orm,
      "drizzle-orm/mysql-core": mysqlCore,
      "@/db": { db },
      "@/db/schema": schema,
      "@/lib/date": { ...dateLib, todayStr: () => today },
      "@/lib/workouts": workoutsLib,
    },
    { process, Map, Set, Number, Boolean, String, JSON },
  );

  return { sqlite, service };
}

test("workouts 服务层：一步直记、归档恢复、跨模式保护、旧端省略热量不抹除与详情汇总", async (t) => {
  const { service } = createWorkoutServiceHarness(t, "2026-12-27");
  const schemas = workoutLogSchemas("2026-12-27");

  // 1. 一步直记瑜伽（自动建项 + 按时长打卡 + 可选消耗热量）
  const req1 = randomUUID();
  const payload1 = schemas.createPayload.parse({
    quickExercise: { name: "流瑜伽", mode: "duration", note: "身心柔韧" },
    date: "2026-12-26",
    durationMinutes: 30,
    intensity: "easy",
    caloriesKcal: 140,
    note: "晨间开肩",
  });
  const res1 = await service.createWorkoutLog("u-1", req1, payload1);
  assert.equal(res1.created, true);
  assert.equal(res1.exercise.mode, "duration");
  assert.equal(res1.entry.mode, "duration");
  assert.equal(res1.entry.durationMinutes, 30);
  assert.equal(res1.entry.caloriesKcal, 140);
  assert.equal(res1.entry.sets.length, 0);

  // 同 requestId 重放幂等返回 created=false 且不重复建项
  const replay1 = await service.createWorkoutLog("u-1", req1, payload1);
  assert.equal(replay1.created, false);
  assert.equal(replay1.entry.id, res1.entry.id);
  assert.equal((await service.listWorkoutExercises("u-1")).length, 1);

  // 2. 归档后通过一步直记同名项目自动恢复并延续对比
  await service.updateWorkoutExercise("u-1", res1.exercise.id, { status: "archived" });
  const payload2 = schemas.createPayload.parse({
    quickExercise: { name: "流瑜伽", mode: "duration" },
    date: "2026-12-27",
    durationMinutes: 45,
    intensity: "moderate",
    caloriesKcal: 195,
  });
  const res2 = await service.createWorkoutLog("u-1", randomUUID(), payload2);
  assert.equal(res2.exercise.id, res1.exercise.id);
  assert.equal(res2.exercise.status, "active");
  assert.equal(res2.entry.comparison.durationDeltaMinutes, 15);
  assert.equal(res2.entry.comparison.isDurationPr, true);
  assert.equal(res2.entry.comparison.caloriesDeltaKcal, 55);

  // 3. 已有历史记录项目禁止切换模式；空项目允许切换模式
  await assert.rejects(
    () => service.updateWorkoutExercise("u-1", res1.exercise.id, { mode: "sets" }),
    service.WorkoutConflict,
  );
  const { exercise: emptyEx } = await service.createWorkoutExercise("u-1", {
    name: "新建空项目",
    note: null,
    mode: "sets",
  });
  const switched = await service.updateWorkoutExercise("u-1", emptyEx.id, { mode: "duration" });
  assert.equal(switched.mode, "duration");

  // 4. 力量项目 + 旧客户端省略 caloriesKcal 更新保留原热量 + 显式 null 清空
  const { exercise: bench } = await service.createWorkoutExercise("u-1", {
    name: "哑铃卧推",
    note: "单只哑铃",
    mode: "sets",
  });
  const benchLog = await service.createWorkoutLog(
    "u-1",
    randomUUID(),
    schemas.createPayload.parse({
      exerciseId: bench.id,
      date: "2026-12-27",
      mode: "sets",
      sets: [{ weightKg: 20, reps: 10 }],
      caloriesKcal: 120,
    }),
  );
  const legacyPatch = await service.updateWorkoutLog(
    "u-1",
    benchLog.entry.id,
    1,
    schemas.updatePayload.parse({ sets: [{ weightKg: 22.5, reps: 10 }], note: "旧端加片" }),
  );
  assert.equal(legacyPatch.version, 2);
  assert.equal(legacyPatch.caloriesKcal, 120);

  const clearPatch = await service.updateWorkoutLog(
    "u-1",
    benchLog.entry.id,
    2,
    schemas.updatePayload.parse({
      mode: "sets",
      sets: [{ weightKg: 22.5, reps: 10 }],
      caloriesKcal: null,
      note: "清空热量",
    }),
  );
  assert.equal(clearPatch.caloriesKcal, null);

  // 跨模式编辑拦截
  await assert.rejects(
    () =>
      service.updateWorkoutLog(
        "u-1",
        res2.entry.id,
        1,
        schemas.updatePayload.parse({ sets: [{ weightKg: 10, reps: 10 }] }),
      ),
    service.WorkoutConflict,
  );

  // 5. 单项目详情与导航汇总校验
  const detail = await service.getWorkoutExerciseDetail("u-1", res1.exercise.id);
  assert.equal(detail.summary.totalSessions, 2);
  assert.equal(detail.summary.totalDurationMinutes, 75);
  assert.equal(detail.summary.totalCaloriesKcal, 335);
  assert.equal(detail.summary.bestDuration.valueMinutes, 45);
  assert.equal(detail.summary.bestVolume, null);
  assert.equal(detail.summary.bestMaxWeight, null);

  const nav = await service.getWorkoutNavSummary("u-1", "2026-12-27");
  assert.equal(nav.todayExercises, 2);
  assert.equal(nav.todayDurationMinutes, 45);
  assert.equal(nav.todayCaloriesKcal, 195);
  assert.equal(nav.todaySets, 1);
});
