/**
 * POST /api/v1/buddy/nudges/read  将全部未读饭搭子提醒标为已读
 */
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { buddyLinkMutationSchema, optionalBuddyBody } from "@/lib/buddy";
import { BuddyServiceError, markBuddyNudgesRead } from "@/services/buddy";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const parsed = buddyLinkMutationSchema.safeParse(await optionalBuddyBody(request));
  if (!parsed.success) return invalidBody(parsed.error);
  try {
    const marked = await markBuddyNudgesRead(session.user.id, undefined, parsed.data.expectedLinkId);
    return Response.json({ ok: true, marked });
  } catch (error) {
    if (error instanceof BuddyServiceError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
    throw error;
  }
}
