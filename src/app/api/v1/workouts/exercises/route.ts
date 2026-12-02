import { getSession, invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { workoutExerciseCreateSchema } from "@/lib/workouts";
import {
  createWorkoutExercise,
  listWorkoutExercises,
  WorkoutConflict,
} from "@/services/workouts";

export async function GET() {
  const session = await getSession();
  if (!session) return unauthorized();
  const exercises = await listWorkoutExercises(session.user.id);
  return Response.json({ exercises });
}

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const parsed = workoutExerciseCreateSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);
  try {
    const { exercise, created } = await createWorkoutExercise(session.user.id, parsed.data);
    return Response.json({ exercise }, { status: created ? 201 : 200 });
  } catch (error) {
    if (error instanceof WorkoutConflict) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    throw error;
  }
}
