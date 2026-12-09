import { require as requireTs } from "tsx/cjs/api";
import assert from "node:assert/strict";
import test from "node:test";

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
} = requireTs("../src/lib/workouts.ts", import.meta.url);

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
    totalSets: 11,
    totalVolumeKg: 4600.75,
    prCount: 2,
  });

  const days = summarizeWorkoutDays(["2026-11-29", "2026-11-30", "2026-12-01"], entries);
  assert.deepEqual(days, [
    { date: "2026-11-29", exerciseCount: 0, totalSets: 0, totalVolumeKg: 0 },
    { date: "2026-11-30", exerciseCount: 2, totalSets: 7, totalVolumeKg: 2500.5 },
    { date: "2026-12-01", exerciseCount: 1, totalSets: 4, totalVolumeKg: 2100.25 },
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
