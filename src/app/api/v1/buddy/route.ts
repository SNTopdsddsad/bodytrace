/**
 * DELETE /api/v1/buddy  立即解除当前 1 对 1 饭搭子关系并静默清空对方桌面小组件
 */
import { requireSession, unauthorized } from "@/lib/api-auth";
import { BuddyServiceError, unbindBuddy } from "@/services/buddy";

export async function DELETE(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  try {
    const result = await unbindBuddy(session.user.id);
    return Response.json(result);
  } catch (error) {
    if (error instanceof BuddyServiceError) {
      return Response.json({ error: error.message }, { status: error.status });
    }
    throw error;
  }
}
