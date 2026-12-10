/**
 * POST /api/v1/buddy/invite  生成 6 位饭搭子邀请口令（24 小时有效）
 */
import { requireSession, unauthorized } from "@/lib/api-auth";
import { BuddyServiceError, createBuddyInvite } from "@/services/buddy";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  try {
    const invite = await createBuddyInvite(session.user.id);
    return Response.json({ invite }, { status: 201 });
  } catch (error) {
    if (error instanceof BuddyServiceError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
