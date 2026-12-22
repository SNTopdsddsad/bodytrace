/**
 * DELETE /api/v1/buddy  立即解除当前 1 对 1 饭搭子关系并静默清空对方桌面小组件
 */
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { buddyLinkMutationSchema, optionalBuddyBody } from "@/lib/buddy";
import { BuddyServiceError, unbindBuddy } from "@/services/buddy";

export async function DELETE(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const parsed = buddyLinkMutationSchema.safeParse(await optionalBuddyBody(request));
  if (!parsed.success) return invalidBody(parsed.error);
  try {
    const result = await unbindBuddy(session.user.id, undefined, parsed.data.expectedLinkId);
    return Response.json(result);
  } catch (error) {
    if (error instanceof BuddyServiceError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
    throw error;
  }
}
