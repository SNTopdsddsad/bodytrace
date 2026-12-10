/**
 * POST /api/v1/buddy/widget-nudge  供 iOS 17+ 桌面小组件 AppIntent 直接触发预设提醒打卡
 *
 * 仅接受 `X-Widget-Token` 受限令牌，执行与 `/api/v1/buddy/nudge` 完全一致的频控与 APNs 推送，
 * 并顺带返回刷新后的脱敏快照以便 WidgetKit 原位更新状态。
 */
import { invalidBody, unauthorized } from "@/lib/api-auth";
import { buddyNudgeSchema } from "@/lib/buddy";
import { authenticateWidgetToken } from "@/services/devices";
import { BuddyServiceError, getBuddyWidgetSnapshot, sendBuddyNudge } from "@/services/buddy";

export async function POST(request: Request) {
  const widgetAuth = await authenticateWidgetToken(request);
  if (!widgetAuth) return unauthorized();

  const rawBody = await request.json().catch(() => ({}));
  const parsed = buddyNudgeSchema.safeParse(rawBody ?? {});
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const result = await sendBuddyNudge(widgetAuth.userId, parsed.data);
    const snapshot = await getBuddyWidgetSnapshot(widgetAuth.userId);
    return Response.json(
      {
        nudge: result.nudge,
        cooldownSeconds: result.cooldownSeconds,
        remainingToday: result.remainingToday,
        pushStatus: result.push.status,
        snapshot,
      },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    if (error instanceof BuddyServiceError) {
      const headers = error.retryAfterSeconds
        ? { "Retry-After": String(error.retryAfterSeconds) }
        : undefined;
      // 冷却或达到每日上限（429）时附带最新快照，方便 iOS 小组件立刻原位刷新为「✓ 已提醒」。
      if (error.status === 429) {
        const snapshot = await getBuddyWidgetSnapshot(widgetAuth.userId).catch(() => null);
        return Response.json(
          snapshot ? { error: error.message, snapshot } : { error: error.message },
          { status: error.status, headers },
        );
      }
      return Response.json({ error: error.message }, { status: error.status, headers });
    }
    throw error;
  }
}
