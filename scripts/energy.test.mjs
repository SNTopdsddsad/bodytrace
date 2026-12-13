import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { require as requireTs } from "tsx/cjs/api";

const { energyReport, energySnapshot, energySchemas, energyConsentSchema } = requireTs("../src/lib/energy.ts", import.meta.url);
const today = "2026-01-02";
const row = { date: "2025-12-31", activeKcal: 400, basalKcal: 1500, estimatedBmr: null, steps: 7200 };
const batch = { from: row.date, asOf: today, syncId: randomUUID(), days: [row] };
const schemas = energySchemas(today);
const syncedAt = new Date("2026-01-02T08:00:00.000Z");
const saved = { ...row, syncedAt, lastCompleteAt: syncedAt, finalized: true };

test("只允许本人每日汇总，拒绝越界、未来、重复、空读数与额外健康明细", () => {
  assert.ok(schemas.batch.safeParse(batch).success);
  for (const override of [
    { date: "2026-01-03" }, { date: "2025-02-29" }, { userId: "other" },
    { workouts: [] }, { balanceKcal: 1 }, { steps: -1 }, { activeKcal: 1.5 },
    { basalKcal: 0 }, { steps: null, activeKcal: null, basalKcal: null },
  ]) assert.equal(schemas.batch.safeParse({ ...batch, days: [{ ...row, ...override }] }).success, false);
  for (const patch of [{ from: today }, { from: "2025-10-04" }, { days: [row, row] }, { asOf: row.date }, { syncId: null }]) {
    assert.equal(schemas.batch.safeParse({ ...batch, ...patch }).success, false);
  }
  assert.ok(schemas.batch.safeParse({ ...batch, days: [] }).success);
  assert.ok(schemas.batch.safeParse({ ...batch, from: "2025-10-05" }).success);
  const enable = { enabled: true, version: 1 };
  assert.equal(energyConsentSchema.safeParse(enable).success, false);
  assert.equal(energyConsentSchema.safeParse({ ...enable, expectedRevision: -1 }).success, false);
  assert.ok(energyConsentSchema.safeParse({ ...enable, expectedRevision: 0 }).success);
  assert.ok(energyConsentSchema.safeParse({ enabled: false, version: 1 }).success);
  assert.equal(schemas.range.safeParse({ from: "2024-12-31", to: today }).success, false);
  assert.equal(schemas.range.safeParse({ from: today, to: "wrong" }).success, false);
  assert.equal(schemas.range.safeParse({ from: today, to: row.date }).success, false);
});

test("跨年和跨月统计只累计已校准的可计算日，漏记不补零，零卡和零活动有效", () => {
  const report = energyReport("2025-12-29", today, today, [
    { ...saved, date: "2025-12-30", activeKcal: null },
    saved, { ...saved, date: "2026-01-01", activeKcal: 0, basalKcal: null, estimatedBmr: 1400 },
    { ...saved, date: today, finalized: false, basalKcal: 300, estimatedBmr: 1400 },
  ], [
    { date: "2025-12-30", calories: 100 }, { date: row.date, calories: 1700 },
    { date: "2026-01-01", calories: 0 }, { date: today, calories: 1300 },
  ]);
  assert.deepEqual(report.days.map(day => day.balanceKcal), [null, null, -200, -1400, -500]);
  assert.deepEqual(report.summary, { validDays: 2, estimatedDays: 1, intakeKcal: 1700,
    totalBurnedKcal: 3300, balanceKcal: -1600, averageBalanceKcal: -800 });
});

test("跨日未校准不算整天，后续补记、删餐即时反映到结果", () => {
  const meals = [{ date: row.date, calories: 2100 }];
  const report = (rows, entries) => energyReport(row.date, row.date, today, rows, entries);
  assert.equal(report([{ ...saved, finalized: false }], meals).summary.validDays, 0);
  assert.equal(report([saved], meals).summary.balanceKcal, 200);
  assert.equal(report([saved], []).summary.balanceKcal, null);
  assert.equal(report([saved], []).days[0].intakeKcal, null);
  assert.equal(report([], meals).summary.averageBalanceKcal, null);
});

test("同一份今日预览过午夜后等待校准，不会把半日静息当全天使用", () => {
  const date = "2026-01-01";
  const meals = [{ date, calories: 1800 }];
  const partial = { ...row, date, activeKcal: 200, basalKcal: 300, estimatedBmr: 1400 };
  const initial = energySnapshot({ ...batch, asOf: date, days: [partial] }, [], syncedAt);
  const preview = energyReport(date, date, date, initial, meals).days[0];
  assert.equal(preview.balanceKcal, 200);
  assert.equal(preview.included, false);
  const after = energyReport(date, date, today, initial, meals).days[0];
  assert.equal(after.pending, true);
  assert.equal(after.basalKcal, null);
  assert.equal(after.totalBurnedKcal, null);
  assert.equal(after.balanceKcal, null);
  assert.equal(after.lastCompleteAt, null);
  const final = energySnapshot({ ...batch, days: [{ ...partial, basalKcal: null, activeKcal: 500 }] }, initial, syncedAt);
  const result = energyReport(date, date, today, final, meals);
  assert.equal(result.summary.balanceKcal, -100);
  assert.equal(result.days[0].pending, false);
  assert.equal(result.days[0].basalSource, "estimated");
});

test("缺少活动、静息、整天或整个窗口均退出统计，保留最后完整时间，补齐后恢复", () => {
  const later = new Date("2026-01-02T09:00:00Z");
  const meals = [{ date: row.date, calories: 2000 }];
  const report = rows => energyReport(row.date, today, today, rows, meals);
  for (const days of [
    [{ ...row, activeKcal: null, basalKcal: 1000 }],
    [{ ...row, activeKcal: 500, basalKcal: null }],
    [{ ...row, date: today }],
    [],
  ]) {
    const next = energySnapshot({ ...batch, days }, [saved], later);
    const { days: [day], summary } = report(next);
    assert.equal(day.syncedAt, later.toISOString());
    assert.equal(day.lastCompleteAt, syncedAt.toISOString());
    assert.equal(day.pending, true);
    assert.equal(day.included, false);
    assert.equal(day.balanceKcal, null);
    assert.equal(summary.validDays, 0);
    assert.equal(summary.balanceKcal, null);
    const restored = report(energySnapshot({ ...batch, days: [{ ...row, activeKcal: 0 }] }, next, later));
    assert.equal(restored.summary.validDays, 1);
    assert.equal(restored.summary.balanceKcal, 500);
    assert.equal(restored.days[0].lastCompleteAt, later.toISOString());
  }
  assert.deepEqual(energySnapshot({ ...batch, from: today, days: [] }, [saved], later), []);
});

test("同日的两次不完整读数不可拼出热量差，整日消失后也不沿用早先预览", () => {
  const first = energySnapshot({ ...batch, days: [{ ...row, date: today }] }, [], syncedAt);
  const meals = [{ date: today, calories: 1900 }];
  for (const days of [[{ ...row, date: today, activeKcal: null }], []]) {
    const next = energySnapshot({ ...batch, days }, first, syncedAt);
    assert.equal(energyReport(today, today, today, next, meals).days[0].balanceKcal, null);
  }
});
