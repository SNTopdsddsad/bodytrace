import { getSession, unauthorized } from "@/lib/api-auth";
import { isValidDateStr, todayStr } from "@/lib/date";
import { getWeekRange } from "@/lib/workouts";
import { getWorkoutDashboard } from "@/services/workouts";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return unauthorized();

  const { searchParams } = new URL(request.url);
  const today = todayStr();
  const rawDate = searchParams.get("date");
  const date = rawDate ?? today;
  if (!isValidDateStr(date)) {
    return Response.json({ error: "date: 请填写有效日期 YYYY-MM-DD" }, { status: 400 });
  }
  if (date > today) {
    return Response.json({ error: "date: 不能查询未来日期" }, { status: 400 });
  }

  const rawWeekStart = searchParams.get("weekStart");
  if (rawWeekStart !== null) {
    if (!isValidDateStr(rawWeekStart)) {
      return Response.json({ error: "weekStart: 请填写有效日期 YYYY-MM-DD" }, { status: 400 });
    }
    if (getWeekRange(rawWeekStart).weekStart > getWeekRange(today).weekStart) {
      return Response.json({ error: "weekStart: 不能查询未来自然周" }, { status: 400 });
    }
  }

  return Response.json(
    await getWorkoutDashboard(session.user.id, date, rawWeekStart ?? undefined),
  );
}
