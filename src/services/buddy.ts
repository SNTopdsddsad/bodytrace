/**
 * 饭搭子（1 对 1 好友共享饮食与桌面小组件）核心业务服务。
 *
 * 事务与并发保障：
 * - 绑定/解绑按排序后的 userId 顺序加 `FOR UPDATE` 行锁，杜绝双人互绑死锁；
 * - 1 对 1 唯一性由 `bodytrace_buddy_member` 主键（userId）在数据库层强保证；
 * - 邀请码输错采用跨进程持久频控（复用 `bodytrace_sms_rate_limit` 表），防 6 位数字爆破；
 * - 所有 APNs 推送均在数据库事务提交后执行，静默刷新异步执行且吞掉网络异常，绝不拖慢或破坏主业务。
 */
import { createHash } from "node:crypto";
import { and, asc, count, desc, eq, gte, inArray, isNull, lte, or } from "drizzle-orm";
import { alias } from "drizzle-orm/mysql-core";
import type { z } from "zod";
import { db } from "@/db";
import {
  buddyInvite,
  buddyLink,
  buddyMember,
  buddyNudge,
  mealEntry,
  mealPhoto,
  smsRateLimit,
  user,
} from "@/db/schema";
import { getMealPhotoUrl } from "@/lib/cos";
import { shiftDate, todayStr } from "@/lib/date";
import { MEAL_ORDER, type MealType } from "@/lib/nutrition";
import {
  BUDDY_BIND_FAIL_LIMIT,
  BUDDY_BIND_FAIL_WINDOW_MS,
  BUDDY_INVITE_TTL_HOURS,
  BUDDY_NUDGE_PRESETS,
  buddyNudgeSchema,
  currentBuddyMealPeriod,
  groupBuddyMeals,
  type BuddyWidgetNudge,
  getBuddyNudgeCooldownSeconds,
  getBuddyNudgeDailyLimit,
  buddyPreferencesSchema,
  computeMutualStreakDays,
  generateBuddyInviteCode,
  normalizeBuddyPair,
  sanitizeBuddyDisplayName,
  shouldPromptRemindBuddy,
  summarizeBuddyPersonToday,
  toBuddyWidgetPerson,
  type BuddyNudgeDto,
  type BuddyNudgePresetKey,
  type BuddyPersonSummaryDto,
  type RawMealForBuddy,
  type RawPhotoForBuddy,
} from "@/lib/buddy";
import { getGoals } from "./goals";
import {
  dispatchApnsToUser, revokeBuddyDevicesInTx, lockWidgetSession, widgetStillAuthorized,
  type PushDispatchSummary, type WidgetAuthorization,
} from "./devices";
import { lockBuddyMembership } from "./buddy-membership";

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class BuddyServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterSeconds?: number,
    readonly code?: "BUDDY_LINK_CHANGED",
  ) {
    super(message);
    this.name = "BuddyServiceError";
  }
}

export type BuddyInviteDto = {
  code: string;
  expiresAt: string;
  deepLink: string;
};

export type BuddyPreferencesDto = {
  sharePhotos: boolean;
  shareCalories: boolean;
};

export type BuddyTodayResponse = {
  isBound: boolean;
  bizDate: string;
  linkId: string | null;
  boundAt: string | null;
  streakDays: number;
  activeInvite: BuddyInviteDto | null;
  myPreferences: BuddyPreferencesDto;
  buddy: BuddyPersonSummaryDto | null;
  me: BuddyPersonSummaryDto;
  latestReceivedNudge: BuddyNudgeDto | null;
  latestSentNudge: BuddyNudgeDto | null;
  todayNudges: BuddyNudgeDto[];
  unreadNudgeCount: number;
  needsRemindBuddy: boolean;
  nudgeCooldownSeconds: number;
  nudgeRemainingToday: number;
  presets: Array<{ key: BuddyNudgePresetKey; label: string; message: string }>;
};

export type BuddyWidgetPersonDto = ReturnType<typeof toBuddyWidgetPerson>;

/** 面向 iOS WidgetKit `BodyTraceBuddyWidget` 的脱敏轻快照（严禁含敏感身份或凭证）。 */
export type BuddyWidgetSnapshotDto = {
  version: 2;
  linkId: string | null;
  isAuthenticated: true;
  isBound: boolean;
  bizDate: string;
  lastNudgePreset: BuddyNudgePresetKey | null;
  remainingToday: number;
  thumbnailUrls: Record<string, string>;
  cooldownUntilUtc: string | null;
  incomingNudge: {
    id: string;
    senderName: string;
    presetKey: BuddyNudgePresetKey;
    message: string;
    createdAtUtc: string;
  } | null;
  buddy: BuddyWidgetPersonDto | null;
  me: BuddyWidgetPersonDto;
  updatedAtUtc: string;
};

function bindFailBucketKey(userId: string): string {
  return createHash("sha256").update(`buddy-bind-fail:${userId}`).digest("hex");
}

async function assertBindNotRateLimited(userId: string, now: Date): Promise<void> {
  const key = bindFailBucketKey(userId);
  const [bucket] = await db.select().from(smsRateLimit).where(eq(smsRateLimit.id, key));
  if (!bucket) return;
  const elapsed = now.getTime() - bucket.windowStartedAt.getTime();
  if (elapsed < BUDDY_BIND_FAIL_WINDOW_MS && bucket.count >= BUDDY_BIND_FAIL_LIMIT) {
    const retrySec = Math.max(
      1,
      Math.ceil((bucket.windowStartedAt.getTime() + BUDDY_BIND_FAIL_WINDOW_MS - now.getTime()) / 1000),
    );
    throw new BuddyServiceError(429, "邀请码输错次数过多，请稍后再试", retrySec);
  }
}

async function recordBindFailure(userId: string, now: Date): Promise<void> {
  const key = bindFailBucketKey(userId);
  await db.transaction(async (tx) => {
    const [bucket] = await tx
      .select()
      .from(smsRateLimit)
      .where(eq(smsRateLimit.id, key))
      .for("update");
    if (!bucket) {
      await tx.insert(smsRateLimit).values({
        id: key,
        windowStartedAt: now,
        count: 1,
        nextAllowedAt: now,
      });
      return;
    }
    const elapsed = now.getTime() - bucket.windowStartedAt.getTime();
    if (elapsed >= BUDDY_BIND_FAIL_WINDOW_MS) {
      await tx
        .update(smsRateLimit)
        .set({ windowStartedAt: now, count: 1, nextAllowedAt: now })
        .where(eq(smsRateLimit.id, key));
    } else {
      await tx
        .update(smsRateLimit)
        .set({ count: bucket.count + 1, nextAllowedAt: now })
        .where(eq(smsRateLimit.id, key));
    }
  });
}

async function clearBindFailures(userId: string): Promise<void> {
  await db.delete(smsRateLimit).where(eq(smsRateLimit.id, bindFailBucketKey(userId))).catch(() => undefined);
}

async function resolveThumbUrlSafe(thumbKey: string): Promise<string | null> {
  try {
    return await getMealPhotoUrl(thumbKey);
  } catch {
    return null;
  }
}

async function loadPersonTodayData(
  userId: string,
  bizDate: string,
  options: { sharePhotos: boolean; shareCalories: boolean },
): Promise<Parameters<typeof summarizeBuddyPersonToday>[0]> {
  const [[owner], entries, photoRows, goals] = await Promise.all([
    db.select({ name: user.name }).from(user).where(eq(user.id, userId)),
    db
      .select({
        mealType: mealEntry.mealType,
        name: mealEntry.name,
        calories: mealEntry.calories,
        createdAt: mealEntry.createdAt,
        mealTime: mealEntry.mealTime,
      })
      .from(mealEntry)
      .where(and(eq(mealEntry.userId, userId), eq(mealEntry.date, bizDate)))
      .orderBy(asc(mealEntry.createdAt), asc(mealEntry.id)),
    db
      .select({
        mealType: mealPhoto.mealType,
        thumbKey: mealPhoto.thumbKey,
        position: mealPhoto.position,
        isCover: mealPhoto.isCover,
        aestheticScore: mealPhoto.aestheticScore,
        isUtility: mealPhoto.isUtility,
        isLowQuality: mealPhoto.isLowQuality,
        createdAt: mealPhoto.createdAt,
        mealTime: mealPhoto.mealTime,
      })
      .from(mealPhoto)
      .where(
        and(
          eq(mealPhoto.userId, userId),
          eq(mealPhoto.date, bizDate),
          inArray(mealPhoto.mealType, MEAL_ORDER),
          isNull(mealPhoto.deletedAt),
        ),
      )
      .orderBy(asc(mealPhoto.createdAt), asc(mealPhoto.position)),
    getGoals(userId),
  ]);

  const rawEntries: RawMealForBuddy[] = entries.map((e) => ({
    mealType: e.mealType,
    mealTime: e.mealTime,
    name: e.name,
    calories: e.calories,
    createdAt: e.createdAt,
  }));

  const rawPhotos: RawPhotoForBuddy[] = await Promise.all(
    photoRows
      .filter((p): p is typeof p & { mealType: MealType } => p.mealType !== "body")
      .map(async (p) => ({
        ...p,
        thumbUrl: options.sharePhotos ? await resolveThumbUrlSafe(p.thumbKey) : null,
      })),
  );

  return {
    displayName: owner?.name ?? "食光好友",
    bizDate,
    entries: rawEntries,
    photos: rawPhotos,
    goalCalories: goals.calories,
    sharePhotos: options.sharePhotos,
    shareCalories: options.shareCalories,
  };
}

function formatBizDate(date: Date): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: process.env.APP_TIMEZONE ?? "Asia/Shanghai",
  }).format(date);
}

function isMysqlDuplicateKeyError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const err = error as { code?: unknown; errno?: unknown; cause?: unknown };
  if (err.code === "ER_DUP_ENTRY" || err.errno === 1062) return true;
  if (err.cause && err.cause !== error) return isMysqlDuplicateKeyError(err.cause);
  return false;
}

async function computeActiveLinkStreak(
  userIdA: string,
  userIdB: string,
  today: string,
  boundAt?: Date,
): Promise<number> {
  const lookbackStart = shiftDate(today, -89);
  const boundBizDate = boundAt ? formatBizDate(boundAt) : null;
  // 共同连签从双方绑定当日开始起算，避免刚绑定即继承绑定前的历史连续天数。
  const fromDate =
    boundBizDate && boundBizDate > lookbackStart ? boundBizDate : lookbackStart;
  if (fromDate > today) return 0;

  const [datesA, datesB] = await Promise.all([
    db
      .selectDistinct({ date: mealEntry.date })
      .from(mealEntry)
      .where(and(eq(mealEntry.userId, userIdA), gte(mealEntry.date, fromDate), lte(mealEntry.date, today))),
    db
      .selectDistinct({ date: mealEntry.date })
      .from(mealEntry)
      .where(and(eq(mealEntry.userId, userIdB), gte(mealEntry.date, fromDate), lte(mealEntry.date, today))),
  ]);
  return computeMutualStreakDays(
    datesA.map((r) => r.date),
    datesB.map((r) => r.date),
    today,
  );
}

/** 生成 6 位饭搭子邀请码（24 小时有效，作废本人历史未用邀请码）。 */
export async function createBuddyInvite(userId: string, now: Date = new Date()): Promise<BuddyInviteDto> {
  const expiresAt = new Date(now.getTime() + BUDDY_INVITE_TTL_HOURS * 3600 * 1000);

  return db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ id: user.id })
      .from(user)
      .where(eq(user.id, userId))
      .for("update");
    if (!owner) throw new BuddyServiceError(401, "未登录");

    const [existingMember] = await tx
      .select({ linkId: buddyMember.linkId })
      .from(buddyMember)
      .where(eq(buddyMember.userId, userId));
    if (existingMember) {
      throw new BuddyServiceError(409, "你已绑定饭搭子，解绑后可重新邀请");
    }

    // 清理本人未消费旧邀请码，避免多码并发。
    await tx
      .delete(buddyInvite)
      .where(and(eq(buddyInvite.creatorUserId, userId), isNull(buddyInvite.usedAt)));

    for (let attempt = 0; attempt < 10; attempt++) {
      const code = generateBuddyInviteCode();
      const [collision] = await tx
        .select({ id: buddyInvite.id })
        .from(buddyInvite)
        .where(eq(buddyInvite.code, code));
      if (collision) continue;

      try {
        await tx.insert(buddyInvite).values({
          creatorUserId: userId,
          code,
          expiresAt,
          createdAt: now,
        });
      } catch (error) {
        if (isMysqlDuplicateKeyError(error)) continue;
        throw error;
      }
      return {
        code,
        expiresAt: expiresAt.toISOString(),
        deepLink: `bodytrace://buddy/join?code=${code}`,
      };
    }
    throw new BuddyServiceError(500, "邀请码生成繁忙，请重试");
  });
}

/** 输入 6 位邀请码，事务内原子绑定双方为 1 对 1 专属饭搭子。 */
export async function bindBuddyByCode(
  userId: string,
  code: string,
  now: Date = new Date(),
): Promise<BuddyTodayResponse> {
  await assertBindNotRateLimited(userId, now);

  const [inviteLookup] = await db
    .select({
      id: buddyInvite.id,
      creatorUserId: buddyInvite.creatorUserId,
      expiresAt: buddyInvite.expiresAt,
      usedAt: buddyInvite.usedAt,
    })
    .from(buddyInvite)
    .where(eq(buddyInvite.code, code));

  if (!inviteLookup || inviteLookup.usedAt !== null || inviteLookup.expiresAt <= now) {
    await recordBindFailure(userId, now);
    throw new BuddyServiceError(404, "邀请码无效或已过期，请让好友重新生成");
  }
  if (inviteLookup.creatorUserId === userId) {
    throw new BuddyServiceError(400, "不能输入自己的邀请码哦，把口令发给好友吧");
  }

  const creatorUserId = inviteLookup.creatorUserId;
  const [firstId, secondId] = normalizeBuddyPair(userId, creatorUserId);

  let linkId = "";

  await db.transaction(async (tx) => {
    // 严格按字典序加锁两位用户，避免互相输入彼此邀请码产生死锁。
    const lockedUsers = await tx
      .select({
        id: user.id,
        name: user.name,
        deletedAt: user.deletedAt,
        deletionRequestedAt: user.deletionRequestedAt,
      })
      .from(user)
      .where(inArray(user.id, [firstId, secondId]))
      .orderBy(asc(user.id))
      .for("update");

    if (lockedUsers.length !== 2) {
      throw new BuddyServiceError(404, "邀请方账号不可用");
    }
    for (const u of lockedUsers) {
      if (u.deletedAt !== null || u.deletionRequestedAt !== null) {
        throw new BuddyServiceError(404, "邀请方账号不可用");
      }
    }

    const [invite] = await tx
      .select()
      .from(buddyInvite)
      .where(eq(buddyInvite.id, inviteLookup.id))
      .for("update");
    if (!invite || invite.usedAt !== null || invite.expiresAt <= now) {
      throw new BuddyServiceError(404, "邀请码无效或已过期");
    }

    const existingMembers = await tx
      .select({ userId: buddyMember.userId })
      .from(buddyMember)
      .where(inArray(buddyMember.userId, [userId, creatorUserId]));
    if (existingMembers.some((m) => m.userId === userId)) {
      throw new BuddyServiceError(409, "你已绑定饭搭子，请先解绑后再绑定新好友");
    }
    if (existingMembers.some((m) => m.userId === creatorUserId)) {
      throw new BuddyServiceError(409, "对方已经绑定其他饭搭子啦");
    }

    const [createdLink] = await tx
      .insert(buddyLink)
      .values({
        userAId: firstId,
        userBId: secondId,
        status: "active",
        createdAt: now,
        updatedAt: now,
      })
      .$returningId();
    linkId = createdLink.id;

    await tx.insert(buddyMember).values([
      {
        userId,
        linkId,
        buddyUserId: creatorUserId,
        sharePhotos: true,
        shareCalories: true,
        createdAt: now,
        updatedAt: now,
      },
      {
        userId: creatorUserId,
        linkId,
        buddyUserId: userId,
        sharePhotos: true,
        shareCalories: true,
        createdAt: now,
        updatedAt: now,
      },
    ]);

    await tx
      .update(buddyInvite)
      .set({ usedByUserId: userId, usedAt: now })
      .where(eq(buddyInvite.id, invite.id));
    // 清理双人各自残留的未用邀请码。
    await tx
      .delete(buddyInvite)
      .where(
        and(
          inArray(buddyInvite.creatorUserId, [userId, creatorUserId]),
          isNull(buddyInvite.usedAt),
        ),
      );
  });

  await clearBindFailures(userId);

  // 事务提交后异步通知邀请方：绑定成功 + 静默刷新桌面小组件。
  void dispatchApnsToUser(creatorUserId, {
    expectedLinkId: linkId,
    pushType: "alert",
    priority: 10,
    collapseId: `bt-buddy-bind-${linkId}`,
    payload: {
      aps: {
        alert: {
          title: "饭搭子绑定成功 ✦",
          body: "打开餐桌，看看彼此的今日食光吧",
        },
        sound: "default",
        "content-available": 1,
      },
      btType: "buddy_bound",
      deepLink: "bodytrace://buddy",
    },
  }).catch(() => undefined);

  const today = await getBuddyToday(userId, todayStr(), now);
  if (today.linkId !== linkId) throw staleBinding();
  return today;
}

/** 更新本人向搭子展示的隐私偏好（是否共享餐照缩略图 / 具体热量数值），并静默刷新对方小组件。 */
export async function updateBuddyPreferences(
  userId: string,
  patch: z.infer<typeof buddyPreferencesSchema>,
  now: Date = new Date(),
): Promise<BuddyPreferencesDto> {
  const { member, saved } = await db.transaction(async (tx) => {
    const pair = await lockBuddyMembership(tx, userId, patch.expectedLinkId);
    if (!pair) {
      if (patch.expectedLinkId) throw staleBinding();
      throw new BuddyServiceError(404, "尚未绑定饭搭子");
    }
    const member = pair.mine;
    const saved = {
      sharePhotos: patch.sharePhotos ?? member.sharePhotos,
      shareCalories: patch.shareCalories ?? member.shareCalories,
    };
    await tx.update(buddyMember).set({ ...saved, updatedAt: now })
      .where(and(eq(buddyMember.userId, userId), eq(buddyMember.linkId, member.linkId)));
    return { member, saved };
  });

  void dispatchApnsToUser(member.buddyUserId, {
    expectedLinkId: member.linkId,
    pushType: "background",
    priority: 5,
    collapseId: `bt-buddy-${member.linkId}`,
    payload: {
      aps: { "content-available": 1 },
      btType: "buddy_sync",
    },
  }).catch(() => undefined);

  return saved;
}

/** 账号生命周期和主动解绑共用撤销路径。通知只保留在内存中，调用者须在提交事务后发送。 */
export async function unbindBuddyAndRevokeDevicesInTx(
  tx: DbTransaction,
  userId: string,
  now: Date = new Date(),
  expectedLinkId?: string,
): Promise<{ exBuddyUserId: string | null; linkId: string | null; notify?: () => Promise<void> }> {
  const pair = await lockBuddyMembership(tx, userId, expectedLinkId);
  if (!pair && expectedLinkId) throw staleBinding();
  await tx.delete(buddyInvite).where(eq(buddyInvite.creatorUserId, userId));
  if (!pair) {
    await revokeBuddyDevicesInTx(tx, [userId]);
    return { exBuddyUserId: null, linkId: null };
  }
  const { mine } = pair;
  await tx.delete(buddyMember).where(eq(buddyMember.linkId, mine.linkId));
  await tx.update(buddyLink)
    .set({ status: "unbound", unboundByUserId: userId, unboundAt: now, updatedAt: now })
    .where(eq(buddyLink.id, mine.linkId));
  const notify = await revokeBuddyDevicesInTx(tx, [userId, mine.buddyUserId]);
  return { exBuddyUserId: mine.buddyUserId, linkId: mine.linkId, notify };
}

/** 旧端省略预期关系时仍只处理事务内最初定位到的那一桌。 */
export async function unbindBuddy(
  userId: string,
  now: Date = new Date(),
  expectedLinkId?: string,
): Promise<{ ok: true }> {
  const result = await db.transaction(async (tx) => {
    await tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for("update");
    const revoked = await unbindBuddyAndRevokeDevicesInTx(tx, userId, now, expectedLinkId);
    if (!revoked.linkId) throw new BuddyServiceError(404, "尚未绑定饭搭子");
    return revoked;
  });
  void result.notify?.().catch(() => undefined);
  return { ok: true };
}

/** 一次联表读取两条互指的成员记录及有效关系，缺失任何一方都不能推断为允许共享。 */
async function readActivePair(conn: Pick<typeof db, "select">, userId: string) {
  const peer = alias(buddyMember, "peer");
  const [pair] = await conn
    .select({ mine: buddyMember, peer, link: buddyLink })
    .from(buddyMember)
    .innerJoin(peer, and(
      eq(peer.userId, buddyMember.buddyUserId),
      eq(peer.buddyUserId, buddyMember.userId),
      eq(peer.linkId, buddyMember.linkId),
    ))
    .innerJoin(buddyLink, and(
      eq(buddyLink.id, buddyMember.linkId),
      eq(buddyLink.status, "active"),
      or(
        and(eq(buddyLink.userAId, buddyMember.userId), eq(buddyLink.userBId, peer.userId)),
        and(eq(buddyLink.userBId, buddyMember.userId), eq(buddyLink.userAId, peer.userId)),
      ),
    ))
    .where(eq(buddyMember.userId, userId));
  return pair;
}

/** 发送前只查时段和时间，不读菜名、不签发餐照地址。 */
async function hasMealInPeriod(tx: DbTransaction, userId: string, input: BuddyWidgetNudge) {
  const entries = await tx
    .select({ mealType: mealEntry.mealType, createdAt: mealEntry.createdAt, mealTime: mealEntry.mealTime })
    .from(mealEntry)
    .where(and(eq(mealEntry.userId, userId), eq(mealEntry.date, input.bizDate)));
  const photos = await tx
    .select({ mealType: mealPhoto.mealType, createdAt: mealPhoto.createdAt, mealTime: mealPhoto.mealTime })
    .from(mealPhoto)
    .where(and(
      eq(mealPhoto.userId, userId), eq(mealPhoto.date, input.bizDate),
      inArray(mealPhoto.mealType, MEAL_ORDER), isNull(mealPhoto.deletedAt),
    ));
  const dishes = photos.filter((row): row is typeof row & { mealType: MealType } => row.mealType !== "body");
  return groupBuddyMeals(entries, dishes).some((group) => group.period === input.period);
}

function staleBinding() {
  return new BuddyServiceError(409, "同桌关系已变化，请刷新后再试", undefined, "BUDDY_LINK_CHANGED");
}

function staleInvitation() {
  return new BuddyServiceError(409, "搭子或这一餐已经变化，请刷新后再试");
}

/** 发送一条预设搭子消息（15 分钟冷却 + 每日 6 次上限 + requestId 幂等 + APNs 推送）。 */
export async function sendBuddyNudge(
  userId: string,
  input: z.infer<typeof buddyNudgeSchema> | BuddyWidgetNudge,
  at?: Date,
  authorization?: WidgetAuthorization,
): Promise<{
  linkId: string;
  nudge: BuddyNudgeDto;
  cooldownSeconds: number;
  remainingToday: number;
  push: PushDispatchSummary;
  created: boolean;
}> {
  const preset = BUDDY_NUDGE_PRESETS[input.presetKey];
  const expected = "period" in input ? input.linkId : input.expectedLinkId;
  const active = await readActivePair(db, userId);
  if (!active || (expected && active.link.id !== expected)) {
    if (expected) throw staleBinding();
    throw new BuddyServiceError(404, "请先绑定一位饭搭子再发送提醒");
  }

  const txResult = await db.transaction(async (tx) => {
    const invitation = "period" in input ? input : null;
    // 纸条同时引用双方用户。先锁用户，避免与注销的外键检查反向等待。
    const users = await tx.select({ id: user.id, name: user.name }).from(user).where(and(
      inArray(user.id, [userId, active.peer.userId]), isNull(user.deletedAt), isNull(user.deletionRequestedAt),
    )).orderBy(asc(user.id)).for("update");
    if (users.length !== 2) throw staleBinding();
    if (authorization && (authorization.userId !== userId || !await lockWidgetSession(tx, authorization))) {
      throw new BuddyServiceError(401, "桌面凭证已失效");
    }
    const pair = await lockBuddyMembership(tx, userId, active.link.id);
    if (!pair || pair.peer.userId !== active.peer.userId) throw staleBinding();
    if (authorization && !await widgetStillAuthorized(tx, authorization)) {
      throw new BuddyServiceError(401, "桌面凭证已失效");
    }
    const member = pair.mine;
    const now = at ?? new Date();
    const bizDate = formatBizDate(now);
    const sender = users.find((owner) => owner.id === userId);
    const senderName = sanitizeBuddyDisplayName(sender?.name);

    // 幂等重放检查（弱网或桌面按钮连点不重复计数、不重复发推送）。
    if (input.requestId) {
      const [existing] = await tx
        .select()
        .from(buddyNudge)
        .where(
          and(
            eq(buddyNudge.senderUserId, userId),
            eq(buddyNudge.requestId, input.requestId),
          ),
        );
      if (existing) {
        if (existing.linkId !== member.linkId || existing.presetKey !== preset.key ||
            (invitation && (invitation.bizDate !== existing.bizDate ||
              invitation.period !== currentBuddyMealPeriod(existing.createdAt)))) {
          throw new BuddyServiceError(409, "请求编号已用于其他搭子消息");
        }
        const [{ totalToday }] = await tx
          .select({ totalToday: count() })
          .from(buddyNudge)
          .where(
            and(
              eq(buddyNudge.linkId, member.linkId),
              eq(buddyNudge.senderUserId, userId),
              eq(buddyNudge.bizDate, bizDate),
            ),
          );
        const elapsedSec = Math.floor((now.getTime() - existing.createdAt.getTime()) / 1000);
        return {
          created: false,
          buddyUserId: member.buddyUserId,
          linkId: member.linkId,
          senderName,
          nudge: {
            id: existing.id,
            presetKey: existing.presetKey,
            message: existing.message,
            senderName,
            isFromMe: true,
            createdAt: existing.createdAt.toISOString(),
            readAt: existing.readAt?.toISOString() ?? null,
          } satisfies BuddyNudgeDto,
          cooldownSeconds: Math.max(0, getBuddyNudgeCooldownSeconds() - elapsedSec),
          remainingToday: Math.max(0, getBuddyNudgeDailyLimit() - (totalToday ?? 0)),
        };
      }
    }

    if (invitation) {
      if (invitation.bizDate !== bizDate ||
          invitation.period !== currentBuddyMealPeriod(now) ||
          !(await hasMealInPeriod(tx, userId, invitation)) ||
          await hasMealInPeriod(tx, member.buddyUserId, invitation)) {
        throw staleInvitation();
      }
    }

    // 与 App 内主动捎话共用冷却和每日额度。
    const cooldownLimitSec = getBuddyNudgeCooldownSeconds();
    if (cooldownLimitSec > 0) {
      const [lastSent] = await tx
        .select({ createdAt: buddyNudge.createdAt })
        .from(buddyNudge)
        .where(and(eq(buddyNudge.linkId, member.linkId), eq(buddyNudge.senderUserId, userId)))
        .orderBy(desc(buddyNudge.createdAt))
        .limit(1);
      if (lastSent) {
        const elapsedSec = Math.floor((now.getTime() - lastSent.createdAt.getTime()) / 1000);
        if (elapsedSec < cooldownLimitSec) {
          const waitSec = cooldownLimitSec - elapsedSec;
          const waitMin = Math.max(1, Math.ceil(waitSec / 60));
          throw new BuddyServiceError(429, `刚刚提醒过 TA 啦，${waitMin} 分钟后再戳吧`, waitSec);
        }
      }
    }

    const dailyLimit = getBuddyNudgeDailyLimit();
    const [{ totalToday }] = await tx
      .select({ totalToday: count() })
      .from(buddyNudge)
      .where(
        and(
          eq(buddyNudge.linkId, member.linkId),
          eq(buddyNudge.senderUserId, userId),
          eq(buddyNudge.bizDate, bizDate),
        ),
      );
    if ((totalToday ?? 0) >= dailyLimit) {
      throw new BuddyServiceError(429, `今日温和提醒已达 ${dailyLimit} 次上限，明天再继续加油吧`);
    }

    const [{ id }] = await tx
      .insert(buddyNudge)
      .values({
        linkId: member.linkId,
        senderUserId: userId,
        receiverUserId: member.buddyUserId,
        presetKey: preset.key,
        message: preset.message,
        bizDate,
        requestId: input.requestId ?? null,
        createdAt: now,
      })
      .$returningId();

    return {
      created: true,
      buddyUserId: member.buddyUserId,
      linkId: member.linkId,
      senderName,
      nudge: {
        id,
        presetKey: preset.key,
        message: preset.message,
        senderName,
        isFromMe: true,
        createdAt: now.toISOString(),
        readAt: null,
      } satisfies BuddyNudgeDto,
      cooldownSeconds: cooldownLimitSec,
      remainingToday: Math.max(0, dailyLimit - ((totalToday ?? 0) + 1)),
    };
  });

  const push: PushDispatchSummary = txResult.created
    ? await dispatchApnsToUser(txResult.buddyUserId, {
        expectedLinkId: txResult.linkId,
        pushType: "alert",
        priority: 10,
        collapseId: `bt-buddy-nudge-${txResult.linkId}`,
        payload: {
          aps: {
            alert: {
              title: `饭搭子 ${preset.pushTitleSuffix}`,
              body: preset.message,
            },
            sound: "default",
            "content-available": 1,
          },
          btType: "buddy_nudge",
          nudgeId: txResult.nudge.id,
          presetKey: preset.key,
          deepLink: "bodytrace://buddy",
        },
      }).catch((): PushDispatchSummary => ({ status: "failed", sentCount: 0, failedCount: 1, invalidatedCount: 0 }))
    : { status: "no_devices", sentCount: 0, failedCount: 0, invalidatedCount: 0 };

  return {
    linkId: txResult.linkId,
    nudge: txResult.nudge,
    cooldownSeconds: txResult.cooldownSeconds,
    remainingToday: txResult.remainingToday,
    push,
    created: txResult.created,
  };
}

/** 已读必须限定本桌，不能顺便处理旧关系或下一桌的纸条。 */
export async function markBuddyNudgesRead(
  userId: string,
  now: Date = new Date(),
  expectedLinkId?: string,
): Promise<number> {
  return db.transaction(async (tx) => {
    const pair = await lockBuddyMembership(tx, userId, expectedLinkId);
    if (!pair) {
      if (expectedLinkId) throw staleBinding();
      return 0;
    }
    const [result] = await tx.update(buddyNudge).set({ readAt: now }).where(and(
      eq(buddyNudge.linkId, pair.link.id), eq(buddyNudge.receiverUserId, userId),
      eq(buddyNudge.senderUserId, pair.peer.userId), isNull(buddyNudge.readAt),
    ));
    return result.affectedRows;
  });
}

/** 查询当前用户的饭搭子今日看板（含未绑定引导态、今日双人饮食对比、连签天数、未读提醒与冷却）。 */
export async function getBuddyToday(
  userId: string,
  bizDate: string = todayStr(),
  now: Date = new Date(),
): Promise<BuddyTodayResponse> {
  const presets = Object.values(BUDDY_NUDGE_PRESETS).map(({ key, label, message }) => ({
    key,
    label,
    message,
  }));

  async function unbound(): Promise<BuddyTodayResponse> {
    const [myData, [invite]] = await Promise.all([
      loadPersonTodayData(userId, bizDate, { sharePhotos: true, shareCalories: true }),
      db
        .select()
        .from(buddyInvite)
        .where(and(eq(buddyInvite.creatorUserId, userId), isNull(buddyInvite.usedAt)))
        .orderBy(desc(buddyInvite.createdAt))
        .limit(1),
    ]);

    const activeInvite: BuddyInviteDto | null =
      invite && invite.expiresAt > now
        ? {
            code: invite.code,
            expiresAt: invite.expiresAt.toISOString(),
            deepLink: `bodytrace://buddy/join?code=${invite.code}`,
          }
        : null;

    return {
      isBound: false,
      bizDate,
      linkId: null,
      boundAt: null,
      streakDays: 0,
      activeInvite,
      myPreferences: { sharePhotos: true, shareCalories: true },
      buddy: null,
      me: summarizeBuddyPersonToday(myData),
      latestReceivedNudge: null,
      latestSentNudge: null,
      todayNudges: [],
      unreadNudgeCount: 0,
      needsRemindBuddy: false,
      nudgeCooldownSeconds: 0,
      nudgeRemainingToday: getBuddyNudgeDailyLimit(),
      presets,
    };
  }

  const pair = await readActivePair(db, userId);
  if (!pair) return unbound();
  const { mine: myMember, peer: buddyMem, link: linkRow } = pair;

  const [myData, peerData, streakDays, todayRows, [latestSentRow], [unreadCountRow], [sentTodayRow]] =
    await Promise.all([
      loadPersonTodayData(userId, bizDate, { sharePhotos: true, shareCalories: true }),
      loadPersonTodayData(myMember.buddyUserId, bizDate, {
        sharePhotos: buddyMem.sharePhotos,
        shareCalories: buddyMem.shareCalories,
      }),
      computeActiveLinkStreak(
        userId,
        myMember.buddyUserId,
        bizDate,
        linkRow.createdAt,
      ),
      db
        .select()
        .from(buddyNudge)
        .where(
          and(
            eq(buddyNudge.linkId, myMember.linkId),
            eq(buddyNudge.bizDate, bizDate),
            or(eq(buddyNudge.senderUserId, userId), eq(buddyNudge.receiverUserId, userId)),
          ),
        )
        .orderBy(desc(buddyNudge.createdAt), desc(buddyNudge.id))
        .limit(12),
      // 冷却跨业务日生效，不能从截断后的今日列表推断。
      db.select().from(buddyNudge)
        .where(and(eq(buddyNudge.linkId, myMember.linkId), eq(buddyNudge.senderUserId, userId)))
        .orderBy(desc(buddyNudge.createdAt), desc(buddyNudge.id))
        .limit(1),
      db
        .select({ value: count() })
        .from(buddyNudge)
        .where(
          and(
            eq(buddyNudge.linkId, myMember.linkId),
            eq(buddyNudge.receiverUserId, userId),
            isNull(buddyNudge.readAt),
          ),
        ),
      db
        .select({ value: count() })
        .from(buddyNudge)
        .where(
          and(
            eq(buddyNudge.linkId, myMember.linkId),
            eq(buddyNudge.senderUserId, userId),
            eq(buddyNudge.bizDate, bizDate),
          ),
        ),
    ]);

  // 签名与统计期间可能发生解绑、换绑或撤回权限。返回前重新核对，丢弃过期结果。
  const current = await readActivePair(db, userId);
  if (!current) return unbound();
  if (current.link.id !== pair.link.id || current.peer.userId !== buddyMem.userId) throw staleBinding();
  const meSummary = summarizeBuddyPersonToday(myData);
  const buddySummary = summarizeBuddyPersonToday({
    ...peerData,
    sharePhotos: buddyMem.sharePhotos && current.peer.sharePhotos,
    shareCalories: buddyMem.shareCalories && current.peer.shareCalories,
  });

  const toNudgeDto = (row: typeof buddyNudge.$inferSelect): BuddyNudgeDto => {
    const isFromMe = row.senderUserId === userId;
    return {
      id: row.id,
      presetKey: row.presetKey,
      message: row.message,
      senderName: isFromMe ? meSummary.displayName : buddySummary.displayName,
      isFromMe,
      createdAt: row.createdAt.toISOString(),
      readAt: row.readAt?.toISOString() ?? null,
    };
  };

  const todayNudges = todayRows.map(toNudgeDto);

  const cooldownLimitSec = getBuddyNudgeCooldownSeconds();
  let nudgeCooldownSeconds = 0;
  if (cooldownLimitSec > 0 && latestSentRow) {
    const elapsed = Math.floor((now.getTime() - latestSentRow.createdAt.getTime()) / 1000);
    nudgeCooldownSeconds = Math.max(0, cooldownLimitSec - elapsed);
  }

  return {
    isBound: true,
    bizDate,
    linkId: myMember.linkId,
    boundAt: linkRow.createdAt.toISOString(),
    streakDays,
    activeInvite: null,
    myPreferences: {
      sharePhotos: current.mine.sharePhotos,
      shareCalories: current.mine.shareCalories,
    },
    buddy: buddySummary,
    me: meSummary,
    todayNudges,
    latestReceivedNudge: todayNudges.find((n) => !n.isFromMe) ?? null,
    latestSentNudge: latestSentRow ? toNudgeDto(latestSentRow) : null,
    unreadNudgeCount: unreadCountRow?.value ?? 0,
    needsRemindBuddy: shouldPromptRemindBuddy(buddySummary.mealSlots, now),
    nudgeCooldownSeconds,
    nudgeRemainingToday: Math.max(0, getBuddyNudgeDailyLimit() - (sentTodayRow?.value ?? 0)),
    presets,
  };
}

/** 构造面向 iOS WidgetKit `BodyTraceBuddyWidget` 的脱敏轻快照（供静默推送与定时刷新拉取）。 */
export async function getBuddyWidgetSnapshot(
  userId: string,
  now: Date = new Date(),
): Promise<BuddyWidgetSnapshotDto> {
  const today = formatBizDate(now);
  const data = await getBuddyToday(userId, today, now);
  const cooldownUntilUtc =
    data.nudgeCooldownSeconds > 0
      ? new Date(now.getTime() + data.nudgeCooldownSeconds * 1000).toISOString()
      : null;

  const thumbnailUrls: Record<string, string> = {};
  return {
    version: 2,
    linkId: data.linkId,
    isAuthenticated: true,
    isBound: data.isBound,
    bizDate: data.bizDate,
    lastNudgePreset: data.latestSentNudge?.presetKey ?? null,
    remainingToday: data.nudgeRemainingToday,
    cooldownUntilUtc,
    incomingNudge:
      data.latestReceivedNudge && data.latestReceivedNudge.readAt === null
        ? {
            id: data.latestReceivedNudge.id,
            senderName: data.latestReceivedNudge.senderName,
            presetKey: data.latestReceivedNudge.presetKey,
            message: data.latestReceivedNudge.message,
            createdAtUtc: data.latestReceivedNudge.createdAt,
          }
        : null,
    buddy: data.buddy ? toBuddyWidgetPerson(data.buddy, thumbnailUrls) : null,
    me: data.isBound
      ? toBuddyWidgetPerson({ ...data.me, photosShared: data.me.photosShared && data.myPreferences.sharePhotos }, thumbnailUrls)
      : { displayName: "我", photosShared: false, meals: [] },
    thumbnailUrls,
    updatedAtUtc: now.toISOString(),
  };
}

/**
 * 饮食记录/餐照在「今日」发生写入或清空后，异步向已绑定搭子发送合并静默 APNs 推送以刷新其桌面小组件。
 * 绝不抛出异常、绝不阻塞主业务响应。
 */
export async function notifyBuddyWidgetRefresh(
  userId: string,
  affectedDate?: string,
): Promise<void> {
  try {
    if (affectedDate && affectedDate !== todayStr()) return;
    const [member] = await db
      .select({ linkId: buddyMember.linkId, buddyUserId: buddyMember.buddyUserId })
      .from(buddyMember)
      .where(eq(buddyMember.userId, userId));
    if (!member) return;

    await dispatchApnsToUser(member.buddyUserId, {
      expectedLinkId: member.linkId,
      pushType: "background",
      priority: 5,
      collapseId: `bt-buddy-${member.linkId}`,
      payload: {
        aps: { "content-available": 1 },
        btType: "buddy_sync",
      },
    });
  } catch (error) {
    console.error("[BodyTrace] 搭子小组件静默刷新推送失败（已忽略，不影响主业务）", error);
  }
}
