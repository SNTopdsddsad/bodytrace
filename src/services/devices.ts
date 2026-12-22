/**
 * 移动端 APNs 和小组件设备授权共用同一行。撤回时同步销毁两种令牌，
 * 仅保留设备编号与撤回时刻，用于拒绝旧会话尚未完成的登记。
 */
import { and, asc, eq, gt, inArray, isNotNull, isNull, ne, or } from "drizzle-orm";
import type { z } from "zod";
import { db } from "@/db";
import { buddyLink, buddyMember, deviceToken, session, user } from "@/db/schema";
import {
  isApnsConfigured,
  sendApnsNotification,
  type ApnsEnvironment,
  type ApnsPushType,
} from "@/lib/apns";
import { devicePushTokenPutSchema, generateWidgetToken, hashWidgetToken } from "@/lib/buddy";
import { lockBuddyMembership } from "./buddy-membership";

type DbTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type DevicePushRegistrationResult = {
  deviceId: string;
  platform: "ios" | "android";
  apnsEnvironment: ApnsEnvironment;
  hasApnsToken: boolean;
  widgetToken: string;
  apnsConfigured: boolean;
};

export type PushDispatchSummary = {
  status: "sent" | "skipped_unconfigured" | "no_devices" | "failed";
  sentCount: number;
  failedCount: number;
  invalidatedCount: number;
};

export class DeviceRegistrationError extends Error {
  constructor(readonly status: 401 | 409, readonly code?: "BUDDY_LINK_CHANGED") {
    super(status === 401 ? "登录状态已变化，请重新登录" : "设备或搭子关系已变化，请刷新后重试");
  }
}

async function lockOwner(tx: DbTransaction, userId: string, sessionId: string) {
  const [owner] = await tx.select({ id: user.id }).from(user).where(and(
    eq(user.id, userId), isNull(user.deletedAt), isNull(user.deletionRequestedAt),
  )).for("update");
  if (!owner) throw new DeviceRegistrationError(401);
  const [live] = await tx.select({ createdAt: session.createdAt }).from(session).where(and(
    eq(session.id, sessionId), eq(session.userId, userId), gt(session.expiresAt, new Date()),
  )).for("update");
  if (!live) throw new DeviceRegistrationError(401);
  return live;
}

const activeToken = or(isNotNull(deviceToken.apnsToken), isNotNull(deviceToken.widgetTokenHash));

/** 设备记录、登录会话和账号必须三者一致，旧版本没有 sessionId 的登记不能被直接使用。 */
function liveSessionJoin() {
  return and(eq(session.id, deviceToken.sessionId), eq(session.userId, deviceToken.userId),
    gt(session.expiresAt, new Date()));
}

/** 同一用户先锁账号，再锁当前关系和设备。旧客户端也必须用仍然有效的登录会话登记。 */
export async function upsertDevicePushToken(
  userId: string,
  input: z.infer<typeof devicePushTokenPutSchema>,
  sessionId: string,
): Promise<DevicePushRegistrationResult> {
  const widgetToken = generateWidgetToken();
  const widgetTokenHash = hashWidgetToken(widgetToken);
  const apns = input.apnsToken?.toLowerCase() ?? null;
  const saved = await db.transaction(async (tx) => {
    const live = await lockOwner(tx, userId, sessionId);
    const pair = await lockBuddyMembership(tx, userId, input.expectedLinkId);
    if (input.expectedLinkId && !pair) throw new DeviceRegistrationError(409, "BUDDY_LINK_CHANGED");

    const identity = and(eq(deviceToken.userId, userId), eq(deviceToken.deviceId, input.deviceId));
    const [existing] = await tx.select().from(deviceToken).where(identity).for("update");
    if (existing?.sessionId && existing.sessionId !== sessionId) {
      const [other] = await tx.select({ createdAt: session.createdAt }).from(session).where(and(
        eq(session.id, existing.sessionId), eq(session.userId, userId), gt(session.expiresAt, new Date()),
      ));
      if (other && other.createdAt >= live.createdAt) throw new DeviceRegistrationError(409);
    }
    // 同一会话在解绑后重新配对时，Flutter 继续使用原 deviceId。恢复只按新登录或新关系判断。
    if (existing?.sessionId && !existing.widgetTokenHash && !existing.apnsToken &&
        live.createdAt <= existing.updatedAt && (!pair || pair.link.createdAt <= existing.updatedAt)) {
      throw new DeviceRegistrationError(409);
    }

    if (apns) {
      const duplicates = await tx.select({
        id: deviceToken.id, userId: deviceToken.userId, sessionId: deviceToken.sessionId,
      }).from(deviceToken).where(and(
        eq(deviceToken.apnsToken, apns), existing ? ne(deviceToken.id, existing.id) : undefined,
      )).orderBy(asc(deviceToken.id)).for("update");
      // 较早的登录会话不能从较新的账号抢回同一个 APNs 通道。
      for (const other of duplicates) {
        if (!other.sessionId || other.sessionId === sessionId) continue;
        const [newer] = await tx.select({ createdAt: session.createdAt }).from(session).where(and(
          eq(session.id, other.sessionId), eq(session.userId, other.userId), gt(session.expiresAt, new Date()),
        ));
        if (newer && newer.createdAt >= live.createdAt) throw new DeviceRegistrationError(409);
      }
      if (duplicates.length) {
        await tx.update(deviceToken).set({ apnsToken: null, widgetTokenHash: null, updatedAt: new Date() })
          .where(inArray(deviceToken.id, duplicates.map((row) => row.id)));
      }
    }
    const preserve = input.apnsToken === undefined && existing?.platform === input.platform &&
      existing.sessionId === sessionId;
    const now = new Date();
    const change = {
      sessionId,
      platform: input.platform,
      apnsToken: preserve ? existing.apnsToken : apns,
      apnsEnvironment: preserve ? existing.apnsEnvironment : input.apnsEnvironment,
      widgetTokenHash,
      updatedAt: now,
    };
    if (existing) {
      await tx.update(deviceToken).set(change).where(identity);
    } else {
      await tx.insert(deviceToken).values({ ...change, userId, deviceId: input.deviceId, createdAt: now });
    }
    return change;
  });
  return {
    deviceId: input.deviceId, platform: input.platform, apnsEnvironment: saved.apnsEnvironment,
    hasApnsToken: saved.apnsToken !== null, widgetToken, apnsConfigured: isApnsConfigured(),
  };
}

/** 迟到的撤回只能作用于原会话。旧版省略编号时覆盖此会话和未迁移的本人设备。 */
export async function removeDevicePushToken(
  userId: string,
  deviceId: string | undefined,
  sessionId: string,
): Promise<number> {
  return db.transaction(async (tx) => {
    await lockOwner(tx, userId, sessionId);
    const [result] = await tx.update(deviceToken)
      .set({ apnsToken: null, widgetTokenHash: null, updatedAt: new Date() })
      .where(and(eq(deviceToken.userId, userId), activeToken,
        or(eq(deviceToken.sessionId, sessionId), isNull(deviceToken.sessionId)),
        deviceId ? eq(deviceToken.deviceId, deviceId) : undefined));
    return result.affectedRows;
  });
}

/** 解绑时双方一起撤回，清空记录时只撤回本人。静默通知只能使用原目的，不重新查询此人新登记的设备。 */
export async function revokeBuddyDevicesInTx(tx: DbTransaction, userIds: string[]): Promise<() => Promise<void>> {
  const old = await tx.select({
    idOwner: deviceToken.userId, sessionId: deviceToken.sessionId,
    id: deviceToken.id, platform: deviceToken.platform, token: deviceToken.apnsToken, environment: deviceToken.apnsEnvironment,
  }).from(deviceToken).where(and(inArray(deviceToken.userId, userIds), activeToken))
    .orderBy(asc(deviceToken.id)).for("update");
  if (old.length > 0) {
    await tx.update(deviceToken).set({ apnsToken: null, widgetTokenHash: null, updatedAt: new Date() })
      .where(inArray(deviceToken.id, old.map((row) => row.id)));
  }
  return async () => {
    if (!isApnsConfigured()) return;
    await Promise.allSettled(old.map(async ({ id, idOwner, sessionId, platform, token, environment }) => {
      if (platform !== "ios" || !token || !sessionId) return;
      const [stillRetired] = await db.select({ id: deviceToken.id }).from(deviceToken)
        .innerJoin(session, liveSessionJoin()).innerJoin(user, eq(user.id, deviceToken.userId))
        .where(and(eq(deviceToken.id, id), eq(deviceToken.userId, idOwner), eq(deviceToken.sessionId, sessionId),
          isNull(user.deletedAt), isNull(user.deletionRequestedAt),
          isNull(deviceToken.apnsToken), isNull(deviceToken.widgetTokenHash)));
      if (!stillRetired) return;
      const [reused] = await db.select({ id: deviceToken.id }).from(deviceToken)
        .where(eq(deviceToken.apnsToken, token)).limit(1);
      if (reused) return;
      await sendApnsNotification({
        token, environment, pushType: "background", priority: 5, expirationEpochSec: 0,
        payload: { aps: { "content-available": 1 }, btType: "buddy_unbound" },
      });
    }));
  };
}

export type WidgetAuthorization = { userId: string; deviceId: string; sessionId: string; tokenHash: string };

/** 受限凭证不能回落到另一个账号的登录态。只把摘要传给事务，不把它写入响应。 */
export async function authenticateWidgetToken(request: Request): Promise<WidgetAuthorization | null> {
  const raw = request.headers.get("x-widget-token")?.trim();
  if (!raw || raw.length < 24 || raw.length > 128) return null;
  const tokenHash = hashWidgetToken(raw);
  const [row] = await db.select({ userId: deviceToken.userId, deviceId: deviceToken.deviceId, sessionId: session.id })
    .from(deviceToken).innerJoin(user, eq(user.id, deviceToken.userId))
    .innerJoin(session, liveSessionJoin())
    .where(and(eq(deviceToken.widgetTokenHash, tokenHash), isNull(user.deletedAt), isNull(user.deletionRequestedAt)));
  return row ? { ...row, tokenHash } : null;
}

/** 邀请写入事务先锁用户、会话，再锁关系和设备，顺序与登记及注销一致。 */
export async function lockWidgetSession(tx: DbTransaction, auth: WidgetAuthorization): Promise<boolean> {
  const [live] = await tx.select({ id: session.id }).from(session).where(and(
    eq(session.id, auth.sessionId), eq(session.userId, auth.userId), gt(session.expiresAt, new Date()),
  )).for("update");
  return !!live;
}

/** 等待关系行锁期间可能换号或到期，写入前对原会话与令牌同时复核。 */
export async function widgetStillAuthorized(tx: DbTransaction, auth: WidgetAuthorization): Promise<boolean> {
  const [live] = await tx.select({ id: deviceToken.id }).from(deviceToken).innerJoin(session, liveSessionJoin()).where(and(
    eq(deviceToken.userId, auth.userId), eq(deviceToken.deviceId, auth.deviceId),
    eq(deviceToken.widgetTokenHash, auth.tokenHash), eq(deviceToken.sessionId, auth.sessionId),
  )).for("update");
  return !!live;
}

/** 发送前再查令牌与关系。迟到的 APNs 拒绝回执只能清掉同一次登记的原令牌。 */
export async function dispatchApnsToUser(
  userId: string,
  options: {
    pushType: ApnsPushType;
    priority: 5 | 10;
    collapseId?: string;
    expectedLinkId?: string;
    payload: Record<string, unknown>;
  },
): Promise<PushDispatchSummary> {
  const result: PushDispatchSummary = { status: "no_devices", sentCount: 0, failedCount: 0, invalidatedCount: 0 };
  if (!isApnsConfigured()) return { ...result, status: "skipped_unconfigured" };

  const targets = await db.select({
    id: deviceToken.id, token: deviceToken.apnsToken, environment: deviceToken.apnsEnvironment,
    hash: deviceToken.widgetTokenHash,
  }).from(deviceToken).innerJoin(session, liveSessionJoin()).where(and(
    eq(deviceToken.userId, userId), eq(deviceToken.platform, "ios"), isNotNull(deviceToken.apnsToken),
  ));

  await Promise.all(targets.map(async ({ id, token, environment, hash }) => {
    if (!token || !hash) return;
    const sameRegistration = and(eq(deviceToken.id, id), eq(deviceToken.userId, userId),
      eq(deviceToken.apnsToken, token), eq(deviceToken.apnsEnvironment, environment),
      eq(deviceToken.widgetTokenHash, hash));
    try {
      const [live] = await db.select({ id: deviceToken.id }).from(deviceToken)
        .innerJoin(session, liveSessionJoin())
        .innerJoin(user, eq(user.id, deviceToken.userId))
        .leftJoin(buddyMember, eq(buddyMember.userId, deviceToken.userId))
        .leftJoin(buddyLink, eq(buddyLink.id, buddyMember.linkId))
        .where(and(sameRegistration, isNull(user.deletedAt), isNull(user.deletionRequestedAt),
          options.expectedLinkId ? and(eq(buddyLink.id, options.expectedLinkId), eq(buddyLink.status, "active")) : undefined));
      if (!live) return;
      const res = await sendApnsNotification({
        token, environment, pushType: options.pushType, priority: options.priority,
        collapseId: options.collapseId, payload: options.payload, expirationEpochSec: 0,
      });
      if (res.ok) {
        result.sentCount++;
        return;
      }
      result.failedCount++;
      if (res.invalidToken) {
        const update = await db.update(deviceToken).set({ apnsToken: null, updatedAt: new Date() })
          .where(sameRegistration).catch(() => null);
        result.invalidatedCount += update?.[0].affectedRows ?? 0;
      }
    } catch {
      result.failedCount++;
    }
  }));
  result.status = result.sentCount ? "sent" : result.failedCount ? "failed" : "no_devices";
  return result;
}
