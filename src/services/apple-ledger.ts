import { eq } from "drizzle-orm";
import type { db } from "@/db";
import { appleStoreLedger, type appleStoreEnvironments } from "@/db/schema";

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** 在写入事务里锁定账本环境。配置漂移或未初始化时拒绝入账。 */
export async function assertAppleLedger(
  tx: Transaction,
  environment: (typeof appleStoreEnvironments)[number],
) {
  const [ledger] = await tx.select({ environment: appleStoreLedger.environment })
    .from(appleStoreLedger)
    .where(eq(appleStoreLedger.id, 1))
    .for("share");
  if (ledger?.environment !== environment) {
    throw new Error("当前服务与 Apple 账本环境不匹配");
  }
}
