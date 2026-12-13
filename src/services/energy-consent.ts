import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { db } from "@/db";
import { energyConsent } from "@/db/schema";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 调用方已锁定账号。关闭时也保留版本，确保延迟到达的首次授权不能恢复已删除的数据。 */
export async function setEnergyConsentInTx(
  tx: Tx, userId: string, change: { enabled: false } | { enabled: true; expectedRevision: number },
) {
  const [current] = await tx.select({ revision: energyConsent.revision }).from(energyConsent)
    .where(eq(energyConsent.userId, userId)).for("update");
  const revision = current?.revision ?? 0;
  if (change.enabled && change.expectedRevision !== revision) return "conflict";
  const next = {
    revision: revision + 1,
    syncId: change.enabled ? randomUUID() : null,
    grantedAt: change.enabled ? new Date() : null,
    version: 1,
  };
  if (current) {
    await tx.update(energyConsent).set(next).where(eq(energyConsent.userId, userId));
  } else {
    await tx.insert(energyConsent).values({ ...next, userId });
  }
  return { syncId: next.syncId, revision: next.revision };
}
