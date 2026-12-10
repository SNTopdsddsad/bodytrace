/**
 * POST /api/v1/buddy/nudges/read  将全部未读饭搭子提醒标为已读
 */
import { requireSession, unauthorized } from "@/lib/api-auth";
import { markBuddyNudgesRead } from "@/services/buddy";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const marked = await markBuddyNudgesRead(session.user.id);
  return Response.json({ ok: true, marked });
}
