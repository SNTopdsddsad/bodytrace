import { z } from "zod";
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { todayStr } from "@/lib/date";
import { workoutLogSchemas } from "@/lib/workouts";
import { deleteWorkoutLog, updateWorkoutLog, WorkoutConflict } from "@/services/workouts";

type Context = { params: Promise<{ id: string }> };
const missing = () => Response.json({ error: "打卡记录不存在" }, { status: 404 });

export async function PATCH(request: Request, { params }: Context) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return Response.json({ error: "记录编号不合法" }, { status: 400 });
  }
  const parsed = workoutLogSchemas(todayStr()).update.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) return invalidBody(parsed.error);
  try {
    const entry = await updateWorkoutLog(
      session.user.id,
      id,
      parsed.data.version,
      parsed.data.log,
    );
    return entry ? Response.json({ entry }) : missing();
  } catch (error) {
    if (error instanceof WorkoutConflict) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    throw error;
  }
}

export async function DELETE(request: Request, { params }: Context) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return Response.json({ error: "记录编号不合法" }, { status: 400 });
  }
  const parsed = workoutLogSchemas(todayStr()).remove.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) return invalidBody(parsed.error);
  try {
    return (await deleteWorkoutLog(session.user.id, id, parsed.data.version))
      ? Response.json({ ok: true })
      : missing();
  } catch (error) {
    if (error instanceof WorkoutConflict) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    throw error;
  }
}
