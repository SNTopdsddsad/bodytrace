/**
 * POST /api/v1/meals/copy
 * 原子复制某历史餐次的全部食物条目到目标日期与餐次，按 requestId 幂等。
 */
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { notifyBuddyWidgetRefresh } from "@/services/buddy";
import {
  MealCopyConflict,
  MealCopyNotFound,
  copyMealEntries,
  mealCopySchema,
} from "@/services/meals";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const parsed = mealCopySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const result = await copyMealEntries(session.user.id, parsed.data);
    if (result.created) {
      void notifyBuddyWidgetRefresh(session.user.id, parsed.data.date);
    }
    return Response.json(
      { entries: result.entries },
      { status: result.created ? 201 : 200 },
    );
  } catch (error) {
    if (error instanceof MealCopyNotFound) {
      return Response.json({ error: error.message }, { status: 404 });
    }
    if (error instanceof MealCopyConflict) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    throw error;
  }
}
