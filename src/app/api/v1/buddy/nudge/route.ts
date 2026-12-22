/**
 * POST /api/v1/buddy/nudge  向饭搭子发送温和预设提醒打卡（15 分钟冷却 + 每日 6 次上限 + APNs 推送）
 */
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { buddyNudgeSchema, optionalBuddyBody } from "@/lib/buddy";
import { BuddyServiceError, sendBuddyNudge } from "@/services/buddy";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const parsed = buddyNudgeSchema.safeParse(await optionalBuddyBody(request));
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const result = await sendBuddyNudge(session.user.id, parsed.data);
    return Response.json(
      {
        nudge: result.nudge,
        linkId: result.linkId,
        cooldownSeconds: result.cooldownSeconds,
        remainingToday: result.remainingToday,
        pushStatus: result.push.status,
      },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    if (error instanceof BuddyServiceError) {
      const headers = error.retryAfterSeconds
        ? { "Retry-After": String(error.retryAfterSeconds) }
        : undefined;
      return Response.json({ error: error.message, code: error.code }, { status: error.status, headers });
    }
    throw error;
  }
}
