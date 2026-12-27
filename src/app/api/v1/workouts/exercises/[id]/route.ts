import { z } from "zod";
import { getSession, invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { workoutExercisePatchSchema } from "@/lib/workouts";
import {
  deleteWorkoutExercise,
  getWorkoutExerciseDetail,
  updateWorkoutExercise,
  WorkoutConflict,
} from "@/services/workouts";

type Context = { params: Promise<{ id: string }> };
const missing = () => Response.json({ error: "动作不存在" }, { status: 404 });

export async function GET(_request: Request, { params }: Context) {
  const session = await getSession();
  if (!session) return unauthorized();
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return Response.json({ error: "动作编号不合法" }, { status: 400 });
  }
  const detail = await getWorkoutExerciseDetail(session.user.id, id);
  return detail ? Response.json(detail) : missing();
}

export async function PATCH(request: Request, { params }: Context) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) {
    return Response.json({ error: "动作编号不合法" }, { status: 400 });
  }
  const parsed = workoutExercisePatchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);
  try {
    const exercise = await updateWorkoutExercise(session.user.id, id, parsed.data);
    return exercise ? Response.json({ exercise }) : missing();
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
    return Response.json({ error: "动作编号不合法" }, { status: 400 });
  }
  return (await deleteWorkoutExercise(session.user.id, id)) ? Response.json({ ok: true }) : missing();
}
