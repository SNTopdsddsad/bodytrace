import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { WorkoutExerciseDetail } from "@/components/app/workout-exercise-detail";
import { getSession } from "@/lib/api-auth";
import { todayStr } from "@/lib/date";
import { getWorkoutExerciseDetail } from "@/services/workouts";

export default async function WorkoutExerciseDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ from?: string | string[] }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const { id } = await params;
  if (!z.string().uuid().safeParse(id).success) notFound();

  const detail = await getWorkoutExerciseDetail(session.user.id, id);
  if (!detail) notFound();

  const query = await searchParams;
  const rawFrom = typeof query.from === "string" ? query.from : null;
  const backHref =
    rawFrom && rawFrom.startsWith("/workouts") && !rawFrom.startsWith("//")
      ? rawFrom
      : "/workouts";

  return <WorkoutExerciseDetail detail={detail} today={todayStr()} backHref={backHref} />;
}
