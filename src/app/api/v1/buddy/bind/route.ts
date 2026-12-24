/**
 * POST /api/v1/buddy/bind  输入 6 位邀请码绑定 1 对 1 专属饭搭子
 */
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { buddyBindSchema } from "@/lib/buddy";
import { BuddyServiceError, bindBuddyByCode } from "@/services/buddy";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const parsed = buddyBindSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const today = await bindBuddyByCode(session.user.id, parsed.data.code);
    return Response.json(today, { status: 201, headers: { "Cache-Control": "private, no-store" } });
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
