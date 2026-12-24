import { z } from "zod";
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { notifyBuddyWidgetRefresh } from "@/services/buddy";
import { setMealPhotoCover } from "@/services/meal-photos";

export async function PATCH(request: Request, { params }: { params: Promise<{ photoId: string }> }) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const parsed = z.uuid().safeParse((await params).photoId);
  if (!parsed.success) return invalidBody(parsed.error);

  const result = await setMealPhotoCover(session.user.id, parsed.data);
  if (!result.ok) return Response.json({ error: result.error }, { status: result.status });
  void notifyBuddyWidgetRefresh(session.user.id, result.photo.date);
  return Response.json({ photo: result.photo }, { headers: { "Cache-Control": "private, no-store" } });
}
