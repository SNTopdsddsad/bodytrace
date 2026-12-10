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
import type { z } from "zod";
import { db } from "@/db";
import {
  buddyInvite,
  buddyLink,
  buddyMember,
  buddyNudge,
  deviceToken,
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
  getBuddyNudgeCooldownSeconds,
  getBuddyNudgeDailyLimit,
  buddyPreferencesSchema,
  computeMutualStreakDays,
  generateBuddyInviteCode,
  normalizeBuddyPair,
  sanitizeBuddyDisplayName,
  shouldPromptRemindBuddy,
  summarizeBuddyPersonToday,
  type BuddyNudgeDto,
  type BuddyNudgePresetKey,
  type BuddyPersonSummaryDto,
  type RawMealForBuddy,
  type RawPhotoForBuddy,
} from "@/lib/buddy";
import { getGoals } from "./goals";
import { dispatchApnsToUser, type PushDispatchSummary } from "./devices";

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export class BuddyServiceError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly retryAfterSeconds?: number,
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
  unreadNudgeCount: number;
  needsRemindBuddy: boolean;
  nudgeCooldownSeconds: number;
  nudgeRemainingToday: number;
  presets: Array<{ key: BuddyNudgePresetKey; label: string; message: string }>;
};

export type BuddyWidgetPersonDto = {
  displayName: string;
  mealSlots: { breakfast: boolean; lunch: boolean; dinner: boolean; snack: boolean };
  mealsCount: number;
  consumedKcal: number | null;
  goalKcal: number | null;
  remainingKcal: number | null;
  caloriesShared: boolean;
  photosShared: boolean;
  latestMealType: MealType | null;
  latestMealLabel: string | null;
  latestFoodName: string | null;
  latestMealKcal: number | null;
  latestTimeHHmm: string | null;
  latestThumbUrl: string | null;
  latestThumbKey: string | null;
};

/** 面向 iOS WidgetKit `BodyTraceBuddyWidget` 的脱敏轻快照（严禁含敏感身份或凭证）。 */
export type BuddyWidgetSnapshotDto = {
  version: 1;
  isAuthenticated: true;
  isBound: boolean;
  bizDate: string;
  streakDays: number;
  needsRemindBuddy: boolean;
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

async function loadPersonTodaySummary(
  userId: string,
  bizDate: string,
  options: { sharePhotos: boolean; shareCalories: boolean },
): Promise<BuddyPersonSummaryDto> {
  const [[owner], entries, photoRows, goals] = await Promise.all([
    db.select({ name: user.name }).from(user).where(eq(user.id, userId)),
    db
      .select({
        mealType: mealEntry.mealType,
        name: mealEntry.name,
        calories: mealEntry.calories,
        createdAt: mealEntry.createdAt,
      })
      .from(mealEntry)
      .where(and(eq(mealEntry.userId, userId), eq(mealEntry.date, bizDate)))
      .orderBy(asc(mealEntry.createdAt), asc(mealEntry.id)),
    db
      .select({
        mealType: mealPhoto.mealType,
        thumbKey: mealPhoto.thumbKey,
        createdAt: mealPhoto.createdAt,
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
    name: e.name,
    calories: e.calories,
    createdAt: e.createdAt,
  }));

  const rawPhotos: RawPhotoForBuddy[] = await Promise.all(
    photoRows
      .filter((p): p is typeof p & { mealType: MealType } => p.mealType !== "body")
      .map(async (p) => ({
        mealType: p.mealType,
        thumbKey: p.thumbKey,
        thumbUrl: options.sharePhotos ? await resolveThumbUrlSafe(p.thumbKey) : null,
        createdAt: p.createdAt,
      })),
  );

  return summarizeBuddyPersonToday({
    displayName: owner?.name ?? "食光好友",
    bizDate,
    entries: rawEntries,
    photos: rawPhotos,
    goalCalories: goals.calories,
    sharePhotos: options.sharePhotos,
    shareCalories: options.shareCalories,
  });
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

  let joinerName = "食光好友";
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
      if (u.id === userId) joinerName = sanitizeBuddyDisplayName(u.name);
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
    pushType: "alert",
    priority: 10,
    collapseId: `bt-buddy-bind-${linkId}`,
    payload: {
      aps: {
        alert: {
          title: "饭搭子绑定成功 ✦",
          body: `${joinerName} 已与你成为专属饭搭子，快去桌面看看彼此的今日食光吧`,
        },
        sound: "default",
        "content-available": 1,
      },
      btType: "buddy_bound",
      deepLink: "bodytrace://buddy",
    },
  }).catch(() => undefined);

  return getBuddyToday(userId, todayStr(), now);
}

/** 更新本人向搭子展示的隐私偏好（是否共享餐照缩略图 / 具体热量数值），并静默刷新对方小组件。 */
export async function updateBuddyPreferences(
  userId: string,
  patch: z.infer<typeof buddyPreferencesSchema>,
  now: Date = new Date(),
): Promise<BuddyPreferencesDto> {
  const [member] = await db
    .select()
    .from(buddyMember)
    .where(eq(buddyMember.userId, userId));
  if (!member) {
    throw new BuddyServiceError(404, "尚未绑定饭搭子");
  }

  const nextSharePhotos = patch.sharePhotos ?? member.sharePhotos;
  const nextShareCalories = patch.shareCalories ?? member.shareCalories;

  await db
    .update(buddyMember)
    .set({
      sharePhotos: nextSharePhotos,
      shareCalories: nextShareCalories,
      updatedAt: now,
    })
    .where(eq(buddyMember.userId, userId));

  void dispatchApnsToUser(member.buddyUserId, {
    pushType: "background",
    priority: 5,
    collapseId: `bt-buddy-${member.linkId}`,
    payload: {
      aps: { "content-available": 1 },
      btType: "buddy_sync",
    },
  }).catch(() => undefined);

  return {
    sharePhotos: nextSharePhotos,
    shareCalories: nextShareCalories,
  };
}

/** 事务内解除用户全部搭子关系并吊销设备推送/小组件令牌（供账号注销/封存复用）。 */
export async function unbindBuddyAndRevokeDevicesInTx(
  tx: DbTransaction,
  userId: string,
  now: Date = new Date(),
): Promise<{ exBuddyUserId: string | null; linkId: string | null }> {
  // 清理本人所有设备推送令牌与受限小组件令牌。
  await tx.delete(deviceToken).where(eq(deviceToken.userId, userId));
  // 清理本人未消费邀请码。
  await tx.delete(buddyInvite).where(eq(buddyInvite.creatorUserId, userId));

  // 先无锁定位 linkId，再统一对共享单行 bodytrace_buddy_link 加排他锁，消除双方并发解绑的 AB-BA 死锁。
  const [member] = await tx
    .select({ linkId: buddyMember.linkId, buddyUserId: buddyMember.buddyUserId })
    .from(buddyMember)
    .where(eq(buddyMember.userId, userId));
  if (!member) {
    return { exBuddyUserId: null, linkId: null };
  }

  const [lockedLink] = await tx
    .select({ id: buddyLink.id, status: buddyLink.status })
    .from(buddyLink)
    .where(eq(buddyLink.id, member.linkId))
    .for("update");
  if (!lockedLink || lockedLink.status !== "active") {
    return { exBuddyUserId: null, linkId: null };
  }

  await tx.delete(buddyMember).where(eq(buddyMember.linkId, member.linkId));
  await tx
    .update(buddyLink)
    .set({
      status: "unbound",
      unboundByUserId: userId,
      unboundAt: now,
      updatedAt: now,
    })
    .where(eq(buddyLink.id, member.linkId));

  return { exBuddyUserId: member.buddyUserId, linkId: member.linkId };
}

/** 主动解除当前 1 对 1 饭搭子绑定，并异步静默刷新对方桌面小组件回到未绑定引导态。 */
export async function unbindBuddy(userId: string, now: Date = new Date()): Promise<{ ok: true }> {
  const result = await db.transaction(async (tx) => {
    const [member] = await tx
      .select({ linkId: buddyMember.linkId, buddyUserId: buddyMember.buddyUserId })
      .from(buddyMember)
      .where(eq(buddyMember.userId, userId));
    if (!member) return null;

    // 双方并发解绑时统一串行锁同一条 buddy_link 主键行，杜绝 InnoDB 死锁。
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
        unboundAt: now,
        updatedAt: now,
      })
      .where(eq(buddyLink.id, member.linkId));
    return member;
  });

  if (!result) {
    throw new BuddyServiceError(404, "尚未绑定饭搭子");
  }

  void dispatchApnsToUser(result.buddyUserId, {
    pushType: "background",
    priority: 5,
    collapseId: `bt-buddy-${result.linkId}`,
    payload: {
      aps: { "content-available": 1 },
      btType: "buddy_unbound",
    },
  }).catch(() => undefined);

  return { ok: true };
}

/** 发送一条温和预设提醒打卡（15 分钟冷却 + 每日 6 次上限 + requestId 幂等 + APNs 推送）。 */
export async function sendBuddyNudge(
  userId: string,
  input: z.infer<typeof buddyNudgeSchema>,
  now: Date = new Date(),
  bizDate: string = todayStr(),
): Promise<{
  nudge: BuddyNudgeDto;
  cooldownSeconds: number;
  remainingToday: number;
  push: PushDispatchSummary;
  created: boolean;
}> {
  const preset = BUDDY_NUDGE_PRESETS[input.presetKey];

  const txResult = await db.transaction(async (tx) => {
    const [member] = await tx
      .select()
      .from(buddyMember)
      .where(eq(buddyMember.userId, userId))
      .for("update");
    if (!member) {
      throw new BuddyServiceError(404, "请先绑定一位饭搭子再发送提醒");
    }

    const [sender] = await tx
      .select({ name: user.name })
      .from(user)
      .where(eq(user.id, userId));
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
        if (existing.presetKey !== preset.key) {
          throw new BuddyServiceError(409, "请求编号已被其他提醒类型占用");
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

    // 校验防打扰冷却（默认 0 关闭方便联调，可通过 BUDDY_NUDGE_COOLDOWN_SECONDS=900 开启）。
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

    // 校验当日次数上限（默认放宽至 999 方便联调，可通过 BUDDY_NUDGE_DAILY_LIMIT=6 收紧）。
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
        pushType: "alert",
        priority: 10,
        collapseId: `bt-buddy-nudge-${txResult.linkId}`,
        payload: {
          aps: {
            alert: {
              title: `${txResult.senderName} ${preset.pushTitleSuffix}`,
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
      })
    : { status: "no_devices", sentCount: 0, failedCount: 0, invalidatedCount: 0 };

  return {
    nudge: txResult.nudge,
    cooldownSeconds: txResult.cooldownSeconds,
    remainingToday: txResult.remainingToday,
    push,
    created: txResult.created,
  };
}

/** 将当前用户收到的全部未读搭子提醒标记为已读。 */
export async function markBuddyNudgesRead(userId: string, now: Date = new Date()): Promise<number> {
  const [result] = await db
    .update(buddyNudge)
    .set({ readAt: now })
    .where(and(eq(buddyNudge.receiverUserId, userId), isNull(buddyNudge.readAt)));
  return result.affectedRows;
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

  const [myMember] = await db
    .select()
    .from(buddyMember)
    .where(eq(buddyMember.userId, userId));

  if (!myMember) {
    const [meSummary, [invite]] = await Promise.all([
      loadPersonTodaySummary(userId, bizDate, { sharePhotos: true, shareCalories: true }),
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
      me: meSummary,
      latestReceivedNudge: null,
      latestSentNudge: null,
      unreadNudgeCount: 0,
      needsRemindBuddy: false,
      nudgeCooldownSeconds: 0,
      nudgeRemainingToday: getBuddyNudgeDailyLimit(),
      presets,
    };
  }

  const [[buddyMem], [linkRow]] = await Promise.all([
    db.select().from(buddyMember).where(eq(buddyMember.userId, myMember.buddyUserId)),
    db.select().from(buddyLink).where(eq(buddyLink.id, myMember.linkId)),
  ]);

  const buddySharePhotos = buddyMem?.sharePhotos ?? true;
  const buddyShareCalories = buddyMem?.shareCalories ?? true;

  const [meSummary, buddySummary, streakDays, recentNudges, [unreadCountRow], [sentTodayRow]] =
    await Promise.all([
      loadPersonTodaySummary(userId, bizDate, { sharePhotos: true, shareCalories: true }),
      loadPersonTodaySummary(myMember.buddyUserId, bizDate, {
        sharePhotos: buddySharePhotos,
        shareCalories: buddyShareCalories,
      }),
      computeActiveLinkStreak(
        userId,
        myMember.buddyUserId,
        bizDate,
        linkRow?.createdAt ?? myMember.createdAt,
      ),
      db
        .select()
        .from(buddyNudge)
        .where(
          and(
            eq(buddyNudge.linkId, myMember.linkId),
            or(eq(buddyNudge.senderUserId, userId), eq(buddyNudge.receiverUserId, userId)),
          ),
        )
        .orderBy(desc(buddyNudge.createdAt))
        .limit(12),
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

  const latestReceivedRow = recentNudges.find(
    (n) => n.receiverUserId === userId && n.bizDate === bizDate,
  );
  const latestSentRow = recentNudges.find((n) => n.senderUserId === userId);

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
    boundAt: linkRow?.createdAt.toISOString() ?? myMember.createdAt.toISOString(),
    streakDays,
    activeInvite: null,
    myPreferences: {
      sharePhotos: myMember.sharePhotos,
      shareCalories: myMember.shareCalories,
    },
    buddy: buddySummary,
    me: meSummary,
    latestReceivedNudge: latestReceivedRow ? toNudgeDto(latestReceivedRow) : null,
    latestSentNudge: latestSentRow ? toNudgeDto(latestSentRow) : null,
    unreadNudgeCount: unreadCountRow?.value ?? 0,
    needsRemindBuddy: shouldPromptRemindBuddy(buddySummary.mealSlots, now),
    nudgeCooldownSeconds,
    nudgeRemainingToday: Math.max(0, getBuddyNudgeDailyLimit() - (sentTodayRow?.value ?? 0)),
    presets,
  };
}

function toWidgetPerson(person: BuddyPersonSummaryDto): BuddyWidgetPersonDto {
  return {
    displayName: person.displayName,
    mealSlots: person.mealSlots,
    mealsCount: person.mealsCount,
    consumedKcal: person.consumedKcal,
    goalKcal: person.goalKcal,
    remainingKcal: person.remainingKcal,
    caloriesShared: person.caloriesShared,
    photosShared: person.photosShared,
    latestMealType: person.latestMeal?.mealType ?? null,
    latestMealLabel: person.latestMeal?.label ?? null,
    latestFoodName: person.latestMeal?.foodName ?? null,
    latestMealKcal: person.latestMeal?.calories ?? null,
    latestTimeHHmm: person.latestMeal?.timeHHmm ?? null,
    latestThumbUrl: person.latestMeal?.thumbUrl ?? null,
    latestThumbKey: person.latestMeal?.thumbKey ?? null,
  };
}

/** 构造面向 iOS WidgetKit `BodyTraceBuddyWidget` 的脱敏轻快照（供静默推送与定时刷新拉取）。 */
export async function getBuddyWidgetSnapshot(
  userId: string,
  now: Date = new Date(),
): Promise<BuddyWidgetSnapshotDto> {
  const today = todayStr();
  const data = await getBuddyToday(userId, today, now);
  const cooldownUntilUtc =
    data.nudgeCooldownSeconds > 0
      ? new Date(now.getTime() + data.nudgeCooldownSeconds * 1000).toISOString()
      : null;

  return {
    version: 1,
    isAuthenticated: true,
    isBound: data.isBound,
    bizDate: data.bizDate,
    streakDays: data.streakDays,
    needsRemindBuddy: data.needsRemindBuddy,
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
    buddy: data.buddy ? toWidgetPerson(data.buddy) : null,
    me: toWidgetPerson(data.me),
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
