/** 删除回执、到期账号的数据清理与可重试的外部删除任务。 */
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, lte, ne, or } from "drizzle-orm";
import { db } from "@/db";
import {
  account, accountCleanup, aiRuntimeConfig, appleSubscription, deletionReceipt, detachedApplePurchase, mealPhoto,
  sandboxAppleSubscription, sandboxSubscriptionEvent, sandboxUserEntitlement, subscriptionEvent, user, userEntitlement,
} from "@/db/schema";
import { appleAccountToken } from "@/lib/apple-store";
import { appleSignIn, decryptAppleRefreshToken, revokeAppleRefreshToken } from "@/lib/apple-signin";
import { deleteMealPhotoObjects, isPhotoStorageConfigured } from "@/lib/cos";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

function digest(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function issueDeletionReceipt(tx: Tx, userId: string, requestedAt: Date, effectiveAt: Date) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(requestedAt.getTime() + 30 * 86_400_000);
  // 并发到达的申请沿用原截止时间，仅最后签发的回执有效。
  await tx.delete(deletionReceipt).where(eq(deletionReceipt.userId, userId));
  await tx.insert(deletionReceipt).values({
    digest: digest(token), userId, status: "pending", effectiveAt, expiresAt,
  });
  return { deletionReceipt: token, receiptExpiresAt: expiresAt.toISOString() };
}

export async function cancelDeletionReceipt(tx: Tx, userId: string) {
  await tx.update(deletionReceipt).set({ status: "cancelled", userId: null })
    .where(eq(deletionReceipt.userId, userId));
}

export async function getDeletionStatus(token: string, now = new Date()) {
  if (!/^[a-zA-Z0-9_-]{43}$/.test(token)) return null;
  const [receipt] = await db.select().from(deletionReceipt).where(eq(deletionReceipt.digest, digest(token)));
  if (!receipt || now >= receipt.expiresAt) return null;
  const { effectiveAt, expiresAt } = receipt;
  let status: "pending" | "processing" | "cancelled" | "completed" = receipt.status;
  if (receipt.status === "pending" && effectiveAt <= now) status = "processing";
  if (receipt.status === "processing") {
    const [job] = await db.select({ id: accountCleanup.id }).from(accountCleanup)
      .where(eq(accountCleanup.receiptDigest, receipt.digest)).limit(1);
    if (!job) status = "completed";
  }
  return { status, effectiveAt: effectiveAt.toISOString(), receiptExpiresAt: expiresAt.toISOString() };
}

/** 必须先持有用户行锁。原始单和退款状态留在各自账本，用户外键由数据库置空。 */
async function detachPurchases(tx: Tx, userId: string, now: Date) {
  for (const [ledger, chain, event, snapshots] of [
    ["primary", appleSubscription, subscriptionEvent, userEntitlement],
    ["sandbox", sandboxAppleSubscription, sandboxSubscriptionEvent, sandboxUserEntitlement],
  ] as const) {
    const [snapshot] = await tx.select().from(snapshots).where(eq(snapshots.userId, userId)).for("update");
    if (snapshot?.source === "app_store" && snapshot.externalSubId) {
      const originalTransactionId = snapshot.externalSubId;
      const [known] = await tx.select({ userId: chain.userId, status: chain.status }).from(chain)
        .where(eq(chain.originalTransactionId, originalTransactionId)).for("update");
      if (snapshot.status === "revoked" && known?.userId === userId && known.status !== "revoked") {
        // 老快照可能早于 ADMIN_REVOKE 事件上线，仍须保留当时的撤权边界。
        await tx.update(chain).set({ status: "revoked", autoRenew: false, revocationDate: snapshot.updatedAt })
          .where(and(eq(chain.userId, userId), lte(chain.purchaseDate, snapshot.updatedAt), ne(chain.status, "revoked")));
      }
      if (!known?.userId) {
        // 老库没有签名时间和当前交易号，不能伪造完整订单。必须由 Apple 双签名补足证据。
        await tx.insert(detachedApplePurchase).values({
          ledger, originalTransactionId, appAccountToken: appleAccountToken(userId), detachedAt: now,
          plan: snapshot.plan, status: snapshot.status, currentPeriodEnd: snapshot.currentPeriodEnd,
          updatedAt: snapshot.updatedAt,
        });
      }
    }
    const [revocation] = await tx.select({ at: event.createdAt }).from(event)
      .where(and(eq(event.userId, userId), eq(event.source, "admin_grant"), eq(event.eventType, "ADMIN_REVOKE")))
      .orderBy(desc(event.createdAt)).limit(1).for("update");
    if (revocation) {
      // 原账号删除后不再能按账号查到人工撤权，须在解除关联前固化到对应的旧交易上。
      await tx.update(chain).set({ status: "revoked", autoRenew: false, revocationDate: revocation.at })
        .where(and(eq(chain.userId, userId), lte(chain.purchaseDate, revocation.at), ne(chain.status, "revoked")));
    }
    await tx.update(chain).set({ detachedAt: now }).where(eq(chain.userId, userId));
    // 非 Apple 事件的幂等键、备注可能包含账号标识，不能随匿名账本保留。
    await tx.delete(event).where(and(eq(event.userId, userId), ne(event.source, "app_store")));
  }
}

async function enqueueAppleRevocations(tx: Tx, userId: string, receiptDigest: string | null, now: Date) {
  const tokens = await tx.select({ token: account.refreshToken }).from(account)
    .where(and(eq(account.userId, userId), eq(account.providerId, "apple"))).for("update");
  for (const { token } of tokens) {
    if (token) await tx.insert(accountCleanup).values({
      id: randomUUID(), receiptDigest, nextAttemptAt: now, kind: "apple", payload: token,
    });
  }
}

/** 历史封存账号偶有遗留登录绑定，登录时只释放凭据，业务数据仍由单独审核的回填脚本处理。 */
export async function releaseArchivedLogin(tx: Tx, userId: string, now: Date) {
  await enqueueAppleRevocations(tx, userId, null, now);
  await tx.delete(account).where(eq(account.userId, userId));
  await tx.update(user).set({
    email: randomUUID() + "@deleted.bodytrace.invalid", emailVerified: false,
    phoneNumber: null, phoneNumberVerified: false, updatedAt: now,
  }).where(eq(user.id, userId));
}

/** 数据库内的个人数据由外键级联删除，原图、缩略图和仍待吊销的密文先写入同一事务。 */
export async function purgeUserInTx(tx: Tx, userId: string, now: Date) {
  const [receipt] = await tx.select({ digest: deletionReceipt.digest }).from(deletionReceipt)
    .where(eq(deletionReceipt.userId, userId)).for("update");
  const receiptDigest = receipt?.digest ?? null;
  const photos = await tx.select({ main: mealPhoto.objectKey, thumb: mealPhoto.thumbKey }).from(mealPhoto)
    .where(eq(mealPhoto.userId, userId)).for("update");
  await enqueueAppleRevocations(tx, userId, receiptDigest, now);
  const keys = new Set(photos.flatMap(({ main, thumb }) => [main, thumb].filter(Boolean)));
  const jobs = [...keys].map(payload => ({
    id: randomUUID(), receiptDigest, nextAttemptAt: now, kind: "cos" as const, payload,
  }));
  for (let i = 0; i < jobs.length; i += 500) await tx.insert(accountCleanup).values(jobs.slice(i, i + 500));
  // 预约任务可能在启动很久后才处理本行，签发时间门槛不得早于本次实际删除。
  await detachPurchases(tx, userId, new Date(Math.max(now.getTime(), Date.now())));
  await tx.update(aiRuntimeConfig).set({ updatedBy: null }).where(eq(aiRuntimeConfig.updatedBy, userId));
  if (receipt) {
    await tx.update(deletionReceipt).set({ userId: null, status: "processing" })
      .where(eq(deletionReceipt.digest, receipt.digest));
  }
  const [removed] = await tx.delete(user).where(eq(user.id, userId));
  if (removed.affectedRows !== 1) throw new Error("账号删除未完成");
}

type Job = typeof accountCleanup.$inferSelect;

async function deletePhotos(jobs: Job[]) {
  if (!jobs.length || !isPhotoStorageConfigured()) return 0;
  const keys = jobs.map(job => job.payload);
  // 兼容历史导入的非标准 key。仍被另一个账号引用的对象绝不能删除。
  const referenced = await db.select({ main: mealPhoto.objectKey, thumb: mealPhoto.thumbKey }).from(mealPhoto)
    .where(or(inArray(mealPhoto.objectKey, keys), inArray(mealPhoto.thumbKey, keys)));
  const skip = new Set(referenced.flatMap(row => [row.main, row.thumb]));
  const ready = jobs.filter(job => !skip.has(job.payload));
  if (!ready.length) return 0;
  await deleteMealPhotoObjects(ready.map(job => job.payload), true);
  await db.delete(accountCleanup).where(inArray(accountCleanup.id, ready.map(job => job.id)));
  return ready.length;
}

/** 先在短事务内领取任务，外部请求在提交后发起。崩溃或部分失败时，下一轮重新领取，删除操作可重复。 */
export async function runAccountCleanup(now = new Date()) {
  await db.delete(deletionReceipt).where(lte(deletionReceipt.expiresAt, now));
  let failed = 0;
  for (let batch = 0; batch < 20; batch++) {
    const jobs = await db.transaction(async tx => {
      const rows = await tx.select().from(accountCleanup).where(lte(accountCleanup.nextAttemptAt, now))
        .orderBy(asc(accountCleanup.nextAttemptAt)).limit(500).for("update", { skipLocked: true });
      if (rows.length) {
        await tx.update(accountCleanup).set({ nextAttemptAt: new Date(now.getTime() + 30 * 60_000) })
          .where(inArray(accountCleanup.id, rows.map(row => row.id)));
      }
      return rows;
    });
    if (!jobs.length) break;
    const photos = jobs.filter(job => job.kind === "cos");
    failed += photos.length - await deletePhotos(photos).catch(() => 0);
    for (const job of jobs.filter(job => job.kind === "apple")) {
      try {
        if (appleSignIn.isConfigured() && await revokeAppleRefreshToken(decryptAppleRefreshToken(job.payload))) {
          await db.delete(accountCleanup).where(eq(accountCleanup.id, job.id));
          continue;
        }
      } catch {
        // 禁止在日志中写入密文、照片路径或第三方响应。
      }
      failed++;
    }
  }
  if (failed) console.error("[BodyTrace] 账号外部清理任务待重试，数量", failed);
}
