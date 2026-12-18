/**
 * 账号注销（7 天冷静期）、期满惰性封存/释放手机号、邮箱与 Apple 绑定、冷静期内登录自动恢复服务。
 *
 * 设计要点：
 * 1. DELETE /api/v1/account 在用户行锁事务内记录 deletionRequestedAt、清空 deletionRestoredAt，
 *    清理未消费的密码重置令牌并立即删除该用户全部 session 行，所有旧 Bearer token / cookie 立刻返回 401；
 *    不物理删除饮食、餐照/COS、食物库、身体指标、补剂或力量训练历史记录。
 * 2. 7 天内重新登录：在创建新会话的同一事务中清除 deletionRequestedAt 并写入 deletionRestoredAt，
 *    通过 GET /api/v1/profile 返回给客户端提示“已自动撤销注销申请”。
 *    任何携带非空 deletionRequestedAt 的并发残留会话均被 isSessionUserActive 拒绝并清理，
 *    杜绝“带注销倒计时继续读写数据”的竞态窗口。
 * 3. 满 7 天未登录：在 Apple 登录、手机号发送/校验验证码、邮箱登录/注册/密码找回与重置、受保护认证路由、
 *    过期会话守卫或维护脚本中，原子封存旧账号（deletedAt = now，释放手机号与邮箱，
 *    清理 session/account 凭据，解除社交关联），此后同手机号或邮箱再次登录将注册为全新独立 user.id。
 */
import { and, eq, isNotNull, isNull, like, lte, or } from "drizzle-orm";
import { db } from "@/db";
import {
  account,
  buddyInvite,
  buddyLink,
  buddyMember,
  dailyEnergy,
  energyConsent,
  deviceToken,
  session,
  user,
  verification,
} from "@/db/schema";
import {
  ACCOUNT_DELETION_GRACE_DAYS,
  ACCOUNT_DELETION_GRACE_MS,
  buildArchivedEmail,
  buildArchivedPhoneNumber,
  computeAccountDeletionEffectiveAt,
  isAccountDeletionExpired,
} from "@/lib/account-deletion";
import { appleSignIn, decryptAppleRefreshToken, revokeAppleRefreshToken } from "@/lib/apple-signin";
import { setEnergyConsentInTx } from "./energy-consent";
import { normalizeMainlandPhoneNumber } from "@/lib/phone-number";

export {
  ACCOUNT_DELETION_GRACE_DAYS,
  ACCOUNT_DELETION_GRACE_MS,
  buildArchivedEmail,
  buildArchivedPhoneNumber,
  computeAccountDeletionEffectiveAt,
  isAccountDeletionExpired,
};

export type AccountDeletionResponse = {
  ok: true;
  graceDays: number;
  deletionRequestedAt: string;
  effectiveAt: string;
};

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

type LockedUserForLifecycle = {
  id: string;
  phoneNumber: string | null;
  email: string;
  deletionRequestedAt: Date | null;
  deletedAt: Date | null;
};

export type UnboundBuddyInfo = {
  exBuddyUserId: string;
  linkId: string;
};

/**
 * 账号注销冷静期与正式封存时解除社交搭子、桌面组件及推送令牌的统一钩子。
 * 兼容仅注入基础认证表的合规单元测试桩（表对象未定义时安全跳过）。
 */
export async function unbindUserSocialRelations(
  tx: DbTransaction,
  userId: string,
): Promise<UnboundBuddyInfo | null> {
  if (deviceToken) {
    await tx.delete(deviceToken).where(eq(deviceToken.userId, userId));
  }
  if (buddyInvite) {
    await tx.delete(buddyInvite).where(eq(buddyInvite.creatorUserId, userId));
  }
  if (!buddyMember || !buddyLink) return null;
  const [member] = await tx
    .select({ linkId: buddyMember.linkId, buddyUserId: buddyMember.buddyUserId })
    .from(buddyMember)
    .where(eq(buddyMember.userId, userId));
  if (!member) return null;

  // 统一先锁共享的 buddy_link 主键行，避免与前搭子并发解绑产生 AB-BA 死锁。
  const [lockedLink] = await tx
    .select({ id: buddyLink.id, status: buddyLink.status })
    .from(buddyLink)
    .where(eq(buddyLink.id, member.linkId))
    .for("update");
  if (!lockedLink || lockedLink.status !== "active") return null;

  await tx.delete(buddyMember).where(eq(buddyMember.linkId, member.linkId));
  await tx
    .update(buddyLink)
    .set({
      status: "unbound",
      unboundByUserId: userId,
      unboundAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(buddyLink.id, member.linkId));

  return { exBuddyUserId: member.buddyUserId, linkId: member.linkId };
}

export type SocialRelationsUnbinder = (
  tx: DbTransaction,
  userId: string,
) => Promise<UnboundBuddyInfo | null | void>;

function dispatchSilentBuddyUnboundPush(unbound: UnboundBuddyInfo | null | void): void {
  if (!unbound?.exBuddyUserId) return;
  void import("@/services/devices")
    .then(({ dispatchApnsToUser }) =>
      dispatchApnsToUser(unbound.exBuddyUserId, {
        pushType: "background",
        priority: 5,
        collapseId: `bt-buddy-${unbound.linkId}`,
        payload: {
          aps: { "content-available": 1 },
          btType: "buddy_unbound",
        },
      }),
    )
    .catch(() => undefined);
}

type AppleToken = { id: string; userId: string; refreshToken: string | null };

async function collectAppleTokens(tx: DbTransaction, userId: string, tokens: AppleToken[]) {
  const rows = await tx.select({
    id: account.id, userId: account.userId, refreshToken: account.refreshToken,
  }).from(account).where(and(
    eq(account.userId, userId), eq(account.providerId, "apple"), isNotNull(account.refreshToken),
  )).for("update");
  tokens.push(...rows);
}

async function revokeStoredAppleToken({ id, userId, refreshToken }: AppleToken) {
  try {
    if (!refreshToken || !appleSignIn.isConfigured()) return;
    if (!await revokeAppleRefreshToken(decryptAppleRefreshToken(refreshToken))) return;
    // 冷静期内保留 sub 绑定。只清除本次吊销的旧密文，不覆盖并发重登写入的新令牌。
    await db.update(account).set({ refreshToken: null, updatedAt: new Date() }).where(and(
      eq(account.id, id), eq(account.userId, userId), eq(account.providerId, "apple"),
      eq(account.refreshToken, refreshToken),
    ));
  } catch {
    // 密钥变更、网络或回写失败均不影响注销。正式封存会对剩余密文再尝试一次。
  }
}

/** 统一在提交后吊销，涵盖登录、会话守卫和定时清理触发的所有封存路径。 */
async function lifecycleTransaction<T>(
  work: (tx: DbTransaction, tokens: AppleToken[]) => Promise<T>,
  waitUntil?: (task: Promise<void>) => void,
): Promise<T> {
  const tokens: AppleToken[] = [];
  const result = await db.transaction(tx => work(tx, tokens));
  if (tokens.length) {
    const task = Promise.all(tokens.map(revokeStoredAppleToken)).then(() => undefined);
    if (waitUntil) waitUntil(task);
    else await task;
  }
  return result;
}

async function archiveLockedUserInTx(
  tx: DbTransaction,
  row: LockedUserForLifecycle,
  now: Date,
  unbindSocial: SocialRelationsUnbinder,
  tokens: AppleToken[],
): Promise<boolean> {
  if (row.deletedAt !== null) {
    // 已封存账号若仍有残留凭据，释放绑定，绝不能重新签发会话。
    const archivedEmail = buildArchivedEmail(row.id);
    if (row.email !== archivedEmail) {
      await tx.update(user).set({ email: archivedEmail, emailVerified: false, updatedAt: now })
        .where(eq(user.id, row.id));
    }
    await collectAppleTokens(tx, row.id, tokens);
    await tx.delete(account).where(eq(account.userId, row.id));
    return false;
  }
  if (!isAccountDeletionExpired(row.deletionRequestedAt, now)) {
    return false;
  }
  const archivedPhone = row.phoneNumber
    ? buildArchivedPhoneNumber(row.phoneNumber, row.id, now)
    : null;
  const archivedEmail = buildArchivedEmail(row.id);

  await tx
    .update(user)
    .set({
      deletedAt: now,
      phoneNumber: archivedPhone,
      phoneNumberVerified: false,
      email: archivedEmail,
      emailVerified: false,
      updatedAt: now,
    })
    .where(eq(user.id, row.id));

  await tx.delete(session).where(eq(session.userId, row.id));
  await tx.delete(energyConsent).where(eq(energyConsent.userId, row.id));
  await tx.delete(dailyEnergy).where(eq(dailyEnergy.userId, row.id));
  await collectAppleTokens(tx, row.id, tokens);
  await tx.delete(account).where(eq(account.userId, row.id));
  // identifier 上建有 verification_identifier_idx，前缀范围扫描不会锁住 sms-login:* 验证码行。
  await tx
    .delete(verification)
    .where(and(like(verification.identifier, "reset-password:%"), eq(verification.value, row.id)));

  await unbindSocial(tx, row.id);
  return true;
}

/**
 * 提交账号注销申请（7 天冷静期）。路由通过 Next.js after 托管已启动的吊销任务，响应不等待 Apple。
 * 若用户不存在、已正式封存或冷静期已届满（顺带完成封存），返回 null 由路由层响应 401。
 */
export async function requestAccountDeletion(
  userId: string,
  now: Date = new Date(),
  unbindSocial: SocialRelationsUnbinder = unbindUserSocialRelations,
  waitUntil: (task: Promise<void>) => void = task => { void task; },
): Promise<AccountDeletionResponse | null> {
  let unboundBuddy: UnboundBuddyInfo | null | void = null;
  const response = await lifecycleTransaction(async (tx, tokens) => {
    const [row] = await tx
      .select({
        id: user.id,
        phoneNumber: user.phoneNumber,
        email: user.email,
        deletionRequestedAt: user.deletionRequestedAt,
        deletedAt: user.deletedAt,
      })
      .from(user)
      .where(eq(user.id, userId))
      .for("update");

    if (!row || row.deletedAt !== null) {
      return null;
    }
    if (isAccountDeletionExpired(row.deletionRequestedAt, now)) {
      await archiveLockedUserInTx(tx, row, now, unbindSocial, tokens);
      return null;
    }

    const deletionRequestedAt = row.deletionRequestedAt ?? now;
    await tx
      .update(user)
      .set({
        deletionRequestedAt,
        deletionRestoredAt: null,
        updatedAt: now,
      })
      .where(eq(user.id, userId));

    // 冷静期内允许恢复历史，恢复后须重新同意才能继续上传。
    await setEnergyConsentInTx(tx, userId, { enabled: false });
    await tx.delete(session).where(eq(session.userId, userId));
    await tx
      .delete(verification)
      .where(and(like(verification.identifier, "reset-password:%"), eq(verification.value, userId)));
    await collectAppleTokens(tx, userId, tokens);
    unboundBuddy = await unbindSocial(tx, userId);

    const effectiveAt = computeAccountDeletionEffectiveAt(deletionRequestedAt);
    return {
      ok: true as const,
      graceDays: ACCOUNT_DELETION_GRACE_DAYS,
      deletionRequestedAt: deletionRequestedAt.toISOString(),
      effectiveAt: effectiveAt.toISOString(),
    };
  }, waitUntil);

  // 事务提交后静默推送给前搭子，即时清空其桌面饭搭子小组件。
  dispatchSilentBuddyUnboundPush(unboundBuddy);
  return response;
}

/** 按主键惰性封存冷静期已届满的账号。 */
export async function archiveExpiredAccountById(
  userId: string,
  now: Date = new Date(),
  unbindSocial: SocialRelationsUnbinder = unbindUserSocialRelations,
): Promise<boolean> {
  return lifecycleTransaction(async (tx, tokens) => {
    const [locked] = await tx
      .select({
        id: user.id,
        phoneNumber: user.phoneNumber,
        email: user.email,
        deletionRequestedAt: user.deletionRequestedAt,
        deletedAt: user.deletedAt,
      })
      .from(user)
      .where(eq(user.id, userId))
      .for("update");

    if (!locked) return false;
    return archiveLockedUserInTx(tx, locked, now, unbindSocial, tokens);
  });
}

/** Apple 登录按 sub 独立查找。与正式封存共用用户行锁，在锁内再次判断冷静期。 */
export async function archiveExpiredAccountByAppleSub(
  appleSub: string,
  now: Date = new Date(),
  unbindSocial: SocialRelationsUnbinder = unbindUserSocialRelations,
): Promise<boolean> {
  if (!appleSub.trim()) return false;
  const [linked] = await db.select({ userId: account.userId, accountId: account.accountId })
    .from(account).where(and(eq(account.providerId, "apple"), eq(account.accountId, appleSub)));
  if (!linked || linked.accountId !== appleSub) return false;
  return archiveExpiredAccountById(linked.userId, now, unbindSocial);
}

/**
 * 手机号发送/校验验证码前调用：若该手机号关联的旧账号已满 7 天冷静期，
 * 先原子封存并释放 phone_number，以便 Better Auth 后续按全新手机号注册新账号。
 */
export async function archiveExpiredAccountByPhone(
  phoneNumber: string,
  now: Date = new Date(),
  unbindSocial: SocialRelationsUnbinder = unbindUserSocialRelations,
): Promise<boolean> {
  const normalized = normalizeMainlandPhoneNumber(phoneNumber);
  if (!normalized) return false;

  const [candidate] = await db
    .select({
      id: user.id,
      deletionRequestedAt: user.deletionRequestedAt,
      deletedAt: user.deletedAt,
    })
    .from(user)
    .where(eq(user.phoneNumber, normalized));

  if (!candidate || candidate.deletedAt !== null || !isAccountDeletionExpired(candidate.deletionRequestedAt, now)) {
    return false;
  }
  return archiveExpiredAccountById(candidate.id, now, unbindSocial);
}

/**
 * 邮箱登录/注册/密码找回前调用：若该邮箱关联的旧账号已满 7 天冷静期，
 * 先原子封存并释放 email 及认证凭据。
 */
export async function archiveExpiredAccountByEmail(
  rawEmail: string,
  now: Date = new Date(),
  unbindSocial: SocialRelationsUnbinder = unbindUserSocialRelations,
): Promise<boolean> {
  const trimmed = rawEmail.trim();
  if (!trimmed) return false;
  const lowered = trimmed.toLowerCase();

  const candidates = await db
    .select({
      id: user.id,
      deletionRequestedAt: user.deletionRequestedAt,
      deletedAt: user.deletedAt,
    })
    .from(user)
    .where(trimmed === lowered ? eq(user.email, trimmed) : or(eq(user.email, trimmed), eq(user.email, lowered)));

  let archivedAny = false;
  for (const candidate of candidates) {
    if (candidate.deletedAt === null && isAccountDeletionExpired(candidate.deletionRequestedAt, now)) {
      if (await archiveExpiredAccountById(candidate.id, now, unbindSocial)) {
        archivedAny = true;
      }
    }
  }
  return archivedAny;
}

/**
 * 密码重置令牌校验/提交前调用：若令牌关联的账号已满 7 天冷静期或已封存，
 * 先完成封存并清理重置令牌，阻止对已过期注销账号改写密码。
 */
export async function archiveExpiredAccountByResetToken(
  rawToken: string,
  now: Date = new Date(),
  unbindSocial: SocialRelationsUnbinder = unbindUserSocialRelations,
): Promise<boolean> {
  const token = rawToken.trim();
  if (!token || token.length > 256) return false;
  const identifier = `reset-password:${token}`;

  const [record] = await db
    .select({ id: verification.id, userId: verification.value })
    .from(verification)
    .where(eq(verification.identifier, identifier));

  if (!record?.userId) return false;

  const [target] = await db
    .select({
      id: user.id,
      deletionRequestedAt: user.deletionRequestedAt,
      deletedAt: user.deletedAt,
    })
    .from(user)
    .where(eq(user.id, record.userId));

  if (!target || target.deletedAt !== null) {
    await db.delete(verification).where(eq(verification.id, record.id));
    return false;
  }
  if (isAccountDeletionExpired(target.deletionRequestedAt, now)) {
    return archiveExpiredAccountById(target.id, now, unbindSocial);
  }
  return false;
}

/**
 * 批量封存所有已过 7 天冷静期但尚未封存的账号（供维护/清理脚本调用）。
 */
export async function archiveAllExpiredAccounts(
  now: Date = new Date(),
  unbindSocial: SocialRelationsUnbinder = unbindUserSocialRelations,
): Promise<number> {
  const cutoff = new Date(now.getTime() - ACCOUNT_DELETION_GRACE_MS);
  const expiredRows = await db
    .select({ id: user.id })
    .from(user)
    .where(and(isNull(user.deletedAt), isNotNull(user.deletionRequestedAt), lte(user.deletionRequestedAt, cutoff)));

  let count = 0;
  let failures = 0;
  for (const row of expiredRows) {
    try {
      if (await archiveExpiredAccountById(row.id, now, unbindSocial)) count++;
    } catch {
      // 每个账号独立事务，单个异常不能阻塞其他已到期账号的清理。
      failures++;
    }
  }
  if (failures) throw new Error(`有 ${failures} 个到期账号未完成封存`);
  return count;
}

export type LoginRequest = {
  startedAt: Date;
  apple?: { bindingId: string; sub: string; refreshToken: string };
};

/** 与注销共用用户行锁。仅成功写入会话的登录才可以恢复账号和更换绑定令牌。 */
export async function createLoginSession<T>(
  userId: string,
  { startedAt, apple }: LoginRequest,
  writeSession: (tx: DbTransaction) => Promise<T>,
): Promise<T | null> {
  return lifecycleTransaction(async (tx, tokens) => {
    const [locked] = await tx
      .select({
        id: user.id,
        phoneNumber: user.phoneNumber,
        email: user.email,
        deletionRequestedAt: user.deletionRequestedAt,
        deletionRestoredAt: user.deletionRestoredAt,
        deletedAt: user.deletedAt,
      })
      .from(user)
      .where(eq(user.id, userId))
      .for("update");

    if (!locked || locked.deletedAt !== null) return null;
    // 时间精度为毫秒。同一毫秒无法证明登录发生在注销之后，要求重新登录。
    if (locked.deletionRequestedAt && startedAt <= locked.deletionRequestedAt) return null;
    // 另一设备已完成恢复时，注销前的旧请求也不能再签发会话或覆盖新令牌。
    if (locked.deletionRestoredAt && startedAt < locked.deletionRestoredAt) return null;
    if (isAccountDeletionExpired(locked.deletionRequestedAt, startedAt)) {
      await archiveLockedUserInTx(tx, locked, startedAt, unbindUserSocialRelations, tokens);
      return null;
    }

    if (apple) {
      const [result] = await tx.update(account)
        .set({ refreshToken: apple.refreshToken, updatedAt: startedAt })
        .where(and(
          eq(account.id, apple.bindingId), eq(account.userId, userId),
          eq(account.providerId, "apple"), eq(account.accountId, apple.sub),
        ));
      if (result.affectedRows !== 1) return null;
    }

    const created = await writeSession(tx);
    if (created == null) throw new Error("登录会话写入失败");
    if (locked.deletionRequestedAt) {
      await tx.update(user).set({
        deletionRequestedAt: null, deletionRestoredAt: startedAt, updatedAt: startedAt,
      }).where(eq(user.id, userId));
    }
    return created;
  });
}

/**
 * 会话守卫辅助检查：
 * - 拒绝已封存（deletedAt != null）账号；
 * - 拒绝任何处于注销状态（deletionRequestedAt != null）的存活会话：
 *   若已满 7 天则顺带惰性封存，若未满 7 天（如并发登录与注销竞态残留会话）则清理残留 session 行并返回 false，
 *   确保只有经过重新登录恢复事务（清空 deletionRequestedAt）后的新会话才可访问业务或认证受保护路由。
 */
export async function isSessionUserActive(
  userId: string,
  now: Date = new Date(),
  unbindSocial: SocialRelationsUnbinder = unbindUserSocialRelations,
): Promise<boolean> {
  const [row] = await db
    .select({
      id: user.id,
      deletionRequestedAt: user.deletionRequestedAt,
      deletedAt: user.deletedAt,
    })
    .from(user)
    .where(eq(user.id, userId));

  if (!row) return false;
  if (row.deletedAt !== null) {
    await db.delete(session).where(eq(session.userId, userId));
    return false;
  }
  if (row.deletionRequestedAt !== null) {
    if (isAccountDeletionExpired(row.deletionRequestedAt, now)) {
      await archiveExpiredAccountById(userId, now, unbindSocial);
    } else {
      await db.delete(session).where(eq(session.userId, userId));
    }
    return false;
  }
  return true;
}

function tryDecodeUriComponent(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

/** 从 Authorization: Bearer 或 Better Auth Cookie 中提取底层未签名 session.token。 */
export function extractRawSessionTokensFromHeaders(headers: Headers | null | undefined): string[] {
  if (!headers) return [];
  const tokens = new Set<string>();

  const authHeader = headers.get("authorization");
  if (authHeader && /^bearer\s+/i.test(authHeader.trim())) {
    const rawBearer = tryDecodeUriComponent(authHeader.trim().slice(7).trim());
    const unsigned = rawBearer.split(".")[0]?.trim();
    if (unsigned) tokens.add(unsigned);
  }

  const cookieHeader = headers.get("cookie");
  if (cookieHeader) {
    for (const part of cookieHeader.split(";")) {
      const eqIdx = part.indexOf("=");
      if (eqIdx <= 0) continue;
      const name = part.slice(0, eqIdx).trim();
      if (!name.endsWith("better-auth.session_token")) continue;
      const value = tryDecodeUriComponent(part.slice(eqIdx + 1).trim());
      const unsigned = value.split(".")[0]?.trim();
      if (unsigned) tokens.add(unsigned);
    }
  }

  return [...tokens];
}

/**
 * 校验请求头关联的会话用户是否仍处于正常活跃状态；
 * 若关联用户处于注销冷静期、冷静期届满或已封存，立即执行封存/清理并返回 false。
 */
export async function purgeInactiveSessionsForHeaders(
  headers: Headers | null | undefined,
  now: Date = new Date(),
  unbindSocial: SocialRelationsUnbinder = unbindUserSocialRelations,
): Promise<boolean> {
  const tokens = extractRawSessionTokensFromHeaders(headers);
  if (tokens.length === 0) return true;

  let allActive = true;
  for (const token of tokens) {
    const [sess] = await db
      .select({ userId: session.userId })
      .from(session)
      .where(eq(session.token, token));
    if (sess && !(await isSessionUserActive(sess.userId, now, unbindSocial))) {
      allActive = false;
    }
  }
  return allActive;
}
