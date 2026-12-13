import { z } from "zod";
import { isValidDateStr, shiftDate } from "./date";

export const energyConsentSchema = z.discriminatedUnion("enabled", [
  z.strictObject({ enabled: z.literal(true), version: z.literal(1), expectedRevision: z.int().nonnegative() }),
  z.strictObject({ enabled: z.literal(false), version: z.literal(1) }),
]);
export type ConsentChange = z.infer<typeof energyConsentSchema>;

export function energySchemas(today: string) {
  const date = z.string().refine(value =>
    isValidDateStr(value) && value >= "1000-01-01" && value <= today, "业务日期无效或晚于今天");
  const day = z.strictObject({
    date,
    activeKcal: z.int().min(0).max(100000).nullable(),
    basalKcal: z.int().positive().max(100000).nullable(),
    estimatedBmr: z.int().positive().max(100000).nullable(),
    steps: z.int().min(0).max(1000000).nullable(),
  }).refine(row => row.activeKcal !== null || row.basalKcal !== null || row.steps !== null,
    "至少需要一项健康读数");
  return {
    range: z.strictObject({ from: date, to: date }).refine(
      value => isValidDateStr(value.to) && value.from <= value.to && value.from >= shiftDate(value.to, -365),
      "请按先后顺序选择最多 366 天",
    ),
    batch: z.strictObject({
      syncId: z.uuid(),
      from: date,
      asOf: date.refine(value => value === today, "已跨日，请重新读取健康数据"),
      days: z.array(day).max(90).refine(
        rows => new Set(rows.map(row => row.date)).size === rows.length, "同一批日期不能重复",
      ),
    }).refine(value => value.from >= shiftDate(today, -89) && value.from <= value.asOf &&
      value.days.every(row => row.date >= value.from), "日期超出本次读取范围"),
  };
}

export type EnergyBatch = z.infer<ReturnType<typeof energySchemas>["batch"]>;
type EnergyDay = EnergyBatch["days"][number] & {
  finalized: boolean; syncedAt: Date; lastCompleteAt: Date | null;
};

/** 一次成功的区间读取代表该范围的最新观察。缺项时保存旧快照，但不再拿它参与统计。 */
export function energySnapshot(batch: EnergyBatch, previous: EnergyDay[], syncedAt: Date): EnergyDay[] {
  const byDate = new Map(previous.map(day => [day.date, day]));
  const rows: EnergyDay[] = batch.days.map(day => {
    const old = byDate.get(day.date);
    byDate.delete(day.date);
    const finalized = day.date < batch.asOf && day.activeKcal !== null &&
      (day.basalKcal !== null || day.estimatedBmr !== null);
    // 不把旧活动消耗与新静息读数拼在一起。再次读到完整数据才能解除待校准状态。
    const source = !finalized && old?.lastCompleteAt ? old : day;
    return {
      date: day.date,
      activeKcal: source.activeKcal,
      basalKcal: source.basalKcal,
      estimatedBmr: source.estimatedBmr,
      steps: day.steps ?? old?.steps ?? null,
      finalized, syncedAt,
      lastCompleteAt: finalized ? syncedAt : old?.lastCompleteAt ?? null,
    };
  });
  // Apple 健康中某天的最后一条样本被移除时，范围查询会完全省略该日。
  for (const old of byDate.values()) {
    if (old.date >= batch.from && old.date <= batch.asOf) {
      rows.push({
        ...old, finalized: false, syncedAt,
        // 今日没有可用样本时不再提供早先的预览。
        ...(old.date === batch.asOf ? { activeKcal: null, basalKcal: null, estimatedBmr: null } : {}),
      });
    }
  }
  return rows;
}

/** 根据饮食快照动态核算，保留未记录和真实 0 的区别。 */
export function energyReport(
  from: string, to: string, today: string,
  readings: EnergyDay[], meals: { date: string; calories: number }[],
) {
  const energy = new Map(readings.map(row => [row.date, row]));
  const intake = new Map(meals.map(row => [row.date, Math.round(row.calories)]));
  const days = [];
  let validDays = 0, totalIntake = 0, totalBurned = 0, estimatedDays = 0;
  for (let date = from; date <= to; date = shiftDate(date, 1)) {
    const row = energy.get(date);
    const intakeKcal = intake.get(date) ?? null;
    const pending = date < today && !!row && !row.finalized;
    const measured = pending ? null : row?.basalKcal ?? null;
    const estimate = pending ? null : row?.estimatedBmr ?? null;
    const useEstimate = estimate !== null &&
      (measured === null || (date === today && estimate > measured));
    const basalKcal = useEstimate ? estimate : measured;
    const basalSource = useEstimate ? "estimated" : measured !== null ? "healthkit" : null;
    const activeKcal = pending && row?.lastCompleteAt ? null : row?.activeKcal ?? null;
    const totalBurnedKcal = basalKcal !== null && activeKcal !== null ? basalKcal + activeKcal : null;
    const balanceKcal = intakeKcal !== null && totalBurnedKcal !== null ? intakeKcal - totalBurnedKcal : null;
    // 今日仅作预览，往日必须完成跨日校准才能返回总消耗与差值。
    const included = date < today && row?.finalized === true && balanceKcal !== null;
    if (included && intakeKcal !== null && totalBurnedKcal !== null) {
      validDays++;
      if (useEstimate) estimatedDays++;
      totalIntake += intakeKcal;
      totalBurned += totalBurnedKcal;
    }
    days.push({
      date, intakeKcal, basalKcal, basalSource, activeKcal, totalBurnedKcal, balanceKcal,
      steps: row?.steps ?? null, syncedAt: row?.syncedAt.toISOString() ?? null,
      lastCompleteAt: row?.lastCompleteAt?.toISOString() ?? null, pending, included,
    });
  }
  return {
    from, to, days,
    summary: {
      validDays, estimatedDays,
      intakeKcal: validDays ? totalIntake : null,
      totalBurnedKcal: validDays ? totalBurned : null,
      balanceKcal: validDays ? totalIntake - totalBurned : null,
      averageBalanceKcal: validDays ? Math.round((totalIntake - totalBurned) / validDays) : null,
    },
  };
}
