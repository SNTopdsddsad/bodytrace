import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { todayStr } from "@/lib/date";
import { workoutLogSchemas } from "@/lib/workouts";
import { createWorkoutLog, WorkoutConflict, WorkoutNotFound } from "@/services/workouts";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const parsed = workoutLogSchemas(todayStr()).create.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) return invalidBody(parsed.error);
  try {
    const { entry, exercise, created } = await createWorkoutLog(
      session.user.id,
      parsed.data.requestId,
      parsed.data.log,
    );
    return Response.json(
      exercise ? { entry, exercise } : { entry },
      { status: created ? 201 : 200 },
    );
  } catch (error) {
    if (error instanceof WorkoutNotFound) {
      return Response.json({ error: error.message }, { status: 404 });
    }
    if (error instanceof WorkoutConflict) {
      return Response.json({ error: error.message }, { status: 409 });
    }
    throw error;
  }
}
