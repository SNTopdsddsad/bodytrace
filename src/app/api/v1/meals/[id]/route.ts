/**
 * PATCH  /api/v1/meals/:id  修改克数 {grams} 或原地移动 {mealType, expectedMealType}
 * DELETE /api/v1/meals/:id  删除一条记录
 */
import { z } from "zod";
import { requireSession, unauthorized, invalidBody } from "@/lib/api-auth";
import { notifyBuddyWidgetRefresh } from "@/services/buddy";
import {
  MealMoveConflict, MealMoveFutureDate, deleteEntry, mealPatchSchema, moveEntry, updateEntryGrams,
} from "@/services/meals";

type Ctx = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, { params }: Ctx) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const { id } = await params;
  if (!z.uuid().safeParse(id).success) {
    return Response.json({ error: "记录编号不合法" }, { status: 400 });
  }
  const parsed = mealPatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const entry = "grams" in parsed.data
      ? await updateEntryGrams(session.user.id, id, parsed.data.grams)
      : await moveEntry(session.user.id, id, parsed.data);
    if (!entry) return Response.json({ error: "记录不存在" }, { status: 404 });
    void notifyBuddyWidgetRefresh(session.user.id, entry.date);
    return Response.json({ entry });
  } catch (error) {
    if (error instanceof MealMoveConflict) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    if (error instanceof MealMoveFutureDate) {
      return Response.json({ error: error.message }, { status: 400 });
    }
    throw error;
  }
}

export async function DELETE(request: Request, { params }: Ctx) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const { id } = await params;
  const ok = await deleteEntry(session.user.id, id);
  if (!ok) return Response.json({ error: "记录不存在" }, { status: 404 });
  void notifyBuddyWidgetRefresh(session.user.id);
  return Response.json({ ok: true });
}
