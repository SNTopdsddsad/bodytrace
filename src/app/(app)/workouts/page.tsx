import { redirect } from "next/navigation";
import { WorkoutsManager } from "@/components/app/workouts-manager";
import { getSession } from "@/lib/api-auth";
import { isValidDateStr, todayStr } from "@/lib/date";
import { getWeekRange } from "@/lib/workouts";
import { getWorkoutDashboard } from "@/services/workouts";

export default async function WorkoutsPage({
  searchParams,
}: {
  searchParams: Promise<{
    date?: string | string[];
    tab?: string | string[];
    week?: string | string[];
  }>;
}) {
  const session = await getSession();
  if (!session) redirect("/login");

  const params = await searchParams;
  const today = todayStr();
  const rawDate = typeof params.date === "string" ? params.date : null;
  const date = rawDate && isValidDateStr(rawDate) && rawDate <= today ? rawDate : today;

  const rawTab = typeof params.tab === "string" ? params.tab : null;
  const initialTab =
    rawTab === "weekly" ? "weekly" : rawTab === "manage" ? "manage" : "checkin";

  const rawWeek = typeof params.week === "string" ? params.week : null;
  const currentWeekStart = getWeekRange(today).weekStart;
  const weekStart =
    rawWeek && isValidDateStr(rawWeek) && getWeekRange(rawWeek).weekStart <= currentWeekStart
      ? rawWeek
      : undefined;

  const data = await getWorkoutDashboard(session.user.id, date, weekStart);

  return (
    <WorkoutsManager
      key={`${date}-${initialTab}`}
      data={data}
      initialTab={initialTab}
    />
  );
}
