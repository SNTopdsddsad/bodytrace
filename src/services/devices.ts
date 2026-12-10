/**
 * 移动端设备推送令牌（APNs）与受限小组件同步令牌服务。
 *
 * 安全约束：
 * - `widgetToken` 仅在服务端保存 SHA-256 哈希，且只允许访问 2 个搭子小组件受限接口；
 * - 登出、账号注销冷静期或正式封存时立即删除设备行，使 APNs 推送与小组件令牌双双失效；
 * - APNs 返回 410 Unregistered / BadDeviceToken 时自动清空脏 Token，防止持续无效投递。
 */
import { and, eq, isNotNull } from "drizzle-orm";
import type { z } from "zod";
import { db } from "@/db";
import { deviceToken, user } from "@/db/schema";
import {
  isApnsConfigured,
  sendApnsNotification,
  type ApnsEnvironment,
  type ApnsPushType,
} from "@/lib/apns";
import {
  devicePushTokenPutSchema,
  generateWidgetToken,
  hashWidgetToken,
} from "@/lib/buddy";
import { isAccountDeletionExpired } from "@/lib/account-deletion";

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

/** 注册或更新当前用户设备的 APNs 令牌，并签发/轮换该设备专属的受限 `widgetToken`。 */
export async function upsertDevicePushToken(
  userId: string,
  input: z.infer<typeof devicePushTokenPutSchema>,
): Promise<DevicePushRegistrationResult> {
  const rawWidgetToken = generateWidgetToken();
  const widgetTokenHash = hashWidgetToken(rawWidgetToken);
  const now = new Date();
  const normalizedApnsToken =
    typeof input.apnsToken === "string" && input.apnsToken.trim().length > 0
      ? input.apnsToken.trim()
      : null;

  const persisted = await db.transaction(async (tx) => {
    const [existing] = await tx
      .select({
        id: deviceToken.id,
        apnsToken: deviceToken.apnsToken,
        apnsEnvironment: deviceToken.apnsEnvironment,
      })
      .from(deviceToken)
      .where(and(eq(deviceToken.userId, userId), eq(deviceToken.deviceId, input.deviceId)))
      .for("update");

    // 同一台物理设备的 APNs Token 换号登录后，先解绑旧账号残留的相同 APNs Token，杜绝串号推送。
    if (normalizedApnsToken) {
      await tx
        .update(deviceToken)
        .set({ apnsToken: null, updatedAt: now })
        .where(eq(deviceToken.apnsToken, normalizedApnsToken));
    }

    if (existing) {
      // 未携带 apnsToken 的纯小组件令牌刷新请求绝不覆盖已登记的真实 apnsEnvironment，
      // 防止首启并发请求乱序落地时把 sandbox 环境误改成 production 导致 BadDeviceToken 清空令牌。
      const preserveExistingApns = input.apnsToken === undefined;
      const nextApnsToken = preserveExistingApns ? existing.apnsToken : normalizedApnsToken;
      const nextApnsEnv = preserveExistingApns ? existing.apnsEnvironment : input.apnsEnvironment;
      await tx
        .update(deviceToken)
        .set({
          platform: input.platform,
          apnsToken: nextApnsToken,
          apnsEnvironment: nextApnsEnv,
          widgetTokenHash,
          updatedAt: now,
        })
        .where(eq(deviceToken.id, existing.id));
      return { apnsToken: nextApnsToken, apnsEnvironment: nextApnsEnv };
    }

    await tx.insert(deviceToken).values({
      userId,
      deviceId: input.deviceId,
      platform: input.platform,
      apnsToken: normalizedApnsToken,
      apnsEnvironment: input.apnsEnvironment,
      widgetTokenHash,
      createdAt: now,
      updatedAt: now,
    });
    return { apnsToken: normalizedApnsToken, apnsEnvironment: input.apnsEnvironment };
  });

  return {
    deviceId: input.deviceId,
    platform: input.platform,
    apnsEnvironment: persisted.apnsEnvironment,
    hasApnsToken: persisted.apnsToken !== null,
    widgetToken: rawWidgetToken,
    apnsConfigured: isApnsConfigured(),
  };
}

/** 退出登录或切服时注销当前设备（或名下全部设备）的 APNs 令牌与受限小组件令牌。 */
export async function removeDevicePushToken(
  userId: string,
  deviceId?: string,
): Promise<number> {
  const condition = deviceId
    ? and(eq(deviceToken.userId, userId), eq(deviceToken.deviceId, deviceId))
    : eq(deviceToken.userId, userId);
  const [result] = await db.delete(deviceToken).where(condition);
  return result.affectedRows;
}

/** 通过 `X-Widget-Token` 鉴权受限小组件请求；账号处于注销冷静期或已封存时立即拒绝。 */
export async function authenticateWidgetToken(
  request: Request,
  now: Date = new Date(),
): Promise<{ userId: string; deviceId: string } | null> {
  const raw = request.headers.get("x-widget-token")?.trim();
  if (!raw || raw.length < 24 || raw.length > 128) return null;

  const hash = hashWidgetToken(raw);
  const [row] = await db
    .select({
      userId: deviceToken.userId,
      deviceId: deviceToken.deviceId,
      deletionRequestedAt: user.deletionRequestedAt,
      deletedAt: user.deletedAt,
    })
    .from(deviceToken)
    .innerJoin(user, eq(user.id, deviceToken.userId))
    .where(eq(deviceToken.widgetTokenHash, hash));

  if (!row) return null;
  if (row.deletedAt !== null || row.deletionRequestedAt !== null) return null;
  if (isAccountDeletionExpired(row.deletionRequestedAt, now)) return null;
  return { userId: row.userId, deviceId: row.deviceId };
}

/** 向指定用户的全部 iOS 已注册设备发送 APNs 推送，并自动清理 410/BadDeviceToken 脏令牌。 */
export async function dispatchApnsToUser(
  userId: string,
  options: {
    pushType: ApnsPushType;
    priority: 5 | 10;
    collapseId?: string;
    payload: Record<string, unknown>;
  },
): Promise<PushDispatchSummary> {
  if (!isApnsConfigured()) {
    return {
      status: "skipped_unconfigured",
      sentCount: 0,
      failedCount: 0,
      invalidatedCount: 0,
    };
  }

  const devices = await db
    .select({
      id: deviceToken.id,
      apnsToken: deviceToken.apnsToken,
      apnsEnvironment: deviceToken.apnsEnvironment,
    })
    .from(deviceToken)
    .where(
      and(
        eq(deviceToken.userId, userId),
        eq(deviceToken.platform, "ios"),
        isNotNull(deviceToken.apnsToken),
      ),
    );

  const validDevices = devices.filter(
    (d): d is { id: string; apnsToken: string; apnsEnvironment: ApnsEnvironment } =>
      typeof d.apnsToken === "string" && d.apnsToken.length > 0,
  );
  if (validDevices.length === 0) {
    return {
      status: "no_devices",
      sentCount: 0,
      failedCount: 0,
      invalidatedCount: 0,
    };
  }

  let sentCount = 0;
  let failedCount = 0;
  const invalidIds: string[] = [];

  await Promise.all(
    validDevices.map(async (device) => {
      const res = await sendApnsNotification({
        token: device.apnsToken,
        environment: device.apnsEnvironment,
        pushType: options.pushType,
        priority: options.priority,
        collapseId: options.collapseId,
        payload: options.payload,
      });
      if (res.ok) {
        sentCount++;
      } else {
        failedCount++;
        console.warn("[BodyTrace] APNs 推送失败", {
          userId,
          deviceRowId: device.id,
          environment: device.apnsEnvironment,
          pushType: options.pushType,
          status: res.status,
          reason: res.reason,
          invalidToken: res.invalidToken,
        });
        if (res.invalidToken) {
          invalidIds.push(device.id);
        }
      }
    }),
  );

  if (invalidIds.length > 0) {
    const now = new Date();
    await Promise.all(
      invalidIds.map((id) =>
        db
          .update(deviceToken)
          .set({ apnsToken: null, updatedAt: now })
          .where(eq(deviceToken.id, id))
          .catch(() => undefined),
      ),
    );
  }

  return {
    status: sentCount > 0 ? "sent" : "failed",
    sentCount,
    failedCount,
    invalidatedCount: invalidIds.length,
  };
}
