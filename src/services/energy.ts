import { and, between, eq, isNull, sql } from "drizzle-orm";
import { db } from "@/db";
import { dailyEnergy, energyConsent, user } from "@/db/schema";
import { energyReport, energySnapshot, type EnergyBatch, type ConsentChange } from "@/lib/energy";
import { setEnergyConsentInTx } from "./energy-consent";
import { getDailyTotals } from "./meals";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 清空、注销、授权与上传用相同的加锁顺序，串行处理同一账号的变更。 */
async function lockOwner(tx: Tx, userId: string) {
  const [row] = await tx.select({ id: user.id }).from(user).where(and(
    eq(user.id, userId), isNull(user.deletedAt), isNull(user.deletionRequestedAt),
  )).for("update");
  return !!row;
}

export async function energyStatus(userId: string) {
  const [row] = await db.select({ syncId: energyConsent.syncId, revision: energyConsent.revision })
    .from(energyConsent).where(eq(energyConsent.userId, userId));
  return row ?? { syncId: null, revision: 0 };
}

export async function changeEnergyConsent(userId: string, action: ConsentChange | "erase") {
  return db.transaction(async tx => {
    if (!await lockOwner(tx, userId)) return null;
    const result = await setEnergyConsentInTx(tx, userId, action === "erase" ? { enabled: false } : action);
    if (action === "erase") await tx.delete(dailyEnergy).where(eq(dailyEnergy.userId, userId));
    return result;
  });
}

export async function syncEnergy(userId: string, batch: EnergyBatch) {
  return db.transaction(async tx => {
    if (!await lockOwner(tx, userId)) return null;
    const [consent] = await tx.select({ id: energyConsent.syncId }).from(energyConsent).where(and(
      eq(energyConsent.userId, userId), eq(energyConsent.syncId, batch.syncId), eq(energyConsent.version, 1),
    ));
    if (!consent) return null;
    const syncedAt = new Date();
    // 一次读取最多 90 天。锁定账号后以同批能量值为单位更新，保留最近完整快照用于核对。
    const previous = await tx.select().from(dailyEnergy).where(and(
      eq(dailyEnergy.userId, userId), between(dailyEnergy.date, batch.from, batch.asOf),
    ));
    const rows = energySnapshot(batch, previous, syncedAt).map(row => ({ ...row, userId }));
    if (rows.length) {
      await tx.insert(dailyEnergy).values(rows).onDuplicateKeyUpdate({ set: {
        activeKcal: sql`VALUES(active_kcal)`,
        basalKcal: sql`VALUES(basal_kcal)`,
        estimatedBmr: sql`VALUES(estimated_bmr)`,
        steps: sql`VALUES(steps)`,
        lastCompleteAt: sql`VALUES(last_complete_at)`,
        finalized: sql`VALUES(finalized)`,
        syncedAt,
      } });
    }
    return { saved: batch.days.length, syncedAt: syncedAt.toISOString() };
  });
}

export async function getEnergyReport(userId: string, from: string, to: string, today: string) {
  const [readings, meals] = await Promise.all([
    db.select().from(dailyEnergy).where(and(eq(dailyEnergy.userId, userId), between(dailyEnergy.date, from, to))),
    getDailyTotals(userId, from, to),
  ]);
  return energyReport(from, to, today, readings, meals);
}
