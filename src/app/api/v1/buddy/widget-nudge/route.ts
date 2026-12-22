/**
 * POST /api/v1/buddy/widget-nudge  供 iOS 17+ 桌面小组件 AppIntent 点击空餐盘邀请搭子吃饭
 *
 * 仅接受 `X-Widget-Token` 受限令牌，执行与 `/api/v1/buddy/nudge` 完全一致的频控与 APNs 推送，
 * 并顺带返回刷新后的脱敏快照以便 WidgetKit 原位更新状态。
 */
import { invalidBody, unauthorized } from "@/lib/api-auth";
import { buddyWidgetNudgeSchema } from "@/lib/buddy";
import { authenticateWidgetToken } from "@/services/devices";
import { BuddyServiceError, getBuddyWidgetSnapshot, sendBuddyNudge } from "@/services/buddy";

export async function POST(request: Request) {
  const widgetAuth = await authenticateWidgetToken(request);
  if (!widgetAuth) return unauthorized();

  const rawBody = await request.json().catch(() => null);
  const parsed = buddyWidgetNudgeSchema.safeParse(rawBody);
  if (!parsed.success) return invalidBody(parsed.error);

  // 纸条已经写入时保留成功回执。读取失败或凭证已变更时不附带任何个人快照。
  async function snapshotIfCurrent(userId: string) {
    try {
      const snapshot = await getBuddyWidgetSnapshot(userId);
      const current = await authenticateWidgetToken(request);
      return current?.userId === userId && current.deviceId === widgetAuth?.deviceId &&
        current.tokenHash === widgetAuth?.tokenHash ? snapshot : undefined;
    } catch {
      return undefined;
    }
  }

  try {
    const result = await sendBuddyNudge(widgetAuth.userId, parsed.data, undefined, widgetAuth);
    const snapshot = await snapshotIfCurrent(widgetAuth.userId);
    return Response.json(
      {
        nudge: result.nudge,
        cooldownSeconds: result.cooldownSeconds,
        remainingToday: result.remainingToday,
        pushStatus: result.push.status,
        snapshot,
      },
      { status: result.created ? 201 : 200, headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (error) {
    if (error instanceof BuddyServiceError) {
      const headers = error.retryAfterSeconds
        ? { "Retry-After": String(error.retryAfterSeconds) }
        : undefined;
      // 旧邀请失效或被限流时返回当前快照，让两个版式一起更新。
      if (error.status === 409 || error.status === 429) {
        const snapshot = await snapshotIfCurrent(widgetAuth.userId);
        return Response.json(
          { error: error.message, code: error.code, snapshot },
          { status: error.status, headers: { ...headers, "Cache-Control": "private, no-store" } },
        );
      }
      return Response.json({ error: error.message }, { status: error.status, headers });
    }
    throw error;
  }
}
