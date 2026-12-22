/**
 * PATCH /api/v1/buddy/preferences  更新本人向搭子共享餐照缩略图 / 具体热量的隐私开关
 */
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { buddyPreferencesSchema } from "@/lib/buddy";
import { BuddyServiceError, updateBuddyPreferences } from "@/services/buddy";

export async function PATCH(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const parsed = buddyPreferencesSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const preferences = await updateBuddyPreferences(session.user.id, parsed.data);
    return Response.json({ preferences });
  } catch (error) {
    if (error instanceof BuddyServiceError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
    throw error;
  }
}
