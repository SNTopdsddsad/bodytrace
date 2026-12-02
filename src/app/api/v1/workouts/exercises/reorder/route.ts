import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { workoutExerciseReorderSchema } from "@/lib/workouts";
import { reorderWorkoutExercises, WorkoutNotFound } from "@/services/workouts";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const parsed = workoutExerciseReorderSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);
  try {
    await reorderWorkoutExercises(session.user.id, parsed.data.exerciseIds);
    return Response.json({ ok: true });
  } catch (error) {
    if (error instanceof WorkoutNotFound) {
      return Response.json({ error: error.message }, { status: 404 });
    }
    throw error;
  }
}
