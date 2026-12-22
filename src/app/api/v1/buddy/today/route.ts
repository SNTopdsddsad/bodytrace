/**
 * GET /api/v1/buddy/today  查询当前用户的 1 对 1 饭搭子今日食光看板与未读提醒
 */
import { getSession, unauthorized } from "@/lib/api-auth";
import { BuddyServiceError, getBuddyToday } from "@/services/buddy";

export async function GET() {
  const session = await getSession();
  if (!session) return unauthorized();
  try {
    const data = await getBuddyToday(session.user.id);
    return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof BuddyServiceError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
    throw error;
  }
}
