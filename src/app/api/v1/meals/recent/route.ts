/**
 * GET /api/v1/meals/recent?date=YYYY-MM-DD&days=14&mealType=breakfast
 * 查询基准日期往前近 N 天（含当天）可复用的历史餐次摘要。
 */
import { getSession, unauthorized } from "@/lib/api-auth";
import { isValidDateStr, todayStr } from "@/lib/date";
import {
  RECENT_MEALS_DEFAULT_DAYS,
  RECENT_MEALS_MAX_DAYS,
  isMealType,
} from "@/lib/meal-reuse";
import { getRecentMeals } from "@/services/meals";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return unauthorized();

  const params = new URL(request.url).searchParams;
  const rawDate = params.get("date");
  const date = rawDate && rawDate.trim() !== "" ? rawDate.trim() : todayStr();
  if (!isValidDateStr(date)) {
    return Response.json({ error: "date 参数格式应为 YYYY-MM-DD" }, { status: 400 });
  }

  const rawDays = params.get("days");
  let days = RECENT_MEALS_DEFAULT_DAYS;
  if (rawDays !== null && rawDays.trim() !== "") {
    if (!/^\d+$/.test(rawDays.trim())) {
      return Response.json(
        { error: `days 参数应为 1–${RECENT_MEALS_MAX_DAYS} 的整数` },
        { status: 400 },
      );
    }
    const parsedDays = Number(rawDays.trim());
    if (parsedDays < 1 || parsedDays > RECENT_MEALS_MAX_DAYS) {
      return Response.json(
        { error: `days 参数应为 1–${RECENT_MEALS_MAX_DAYS} 的整数` },
        { status: 400 },
      );
    }
    days = parsedDays;
  }

  const rawMealType = params.get("mealType");
  let mealType = undefined;
  if (rawMealType !== null && rawMealType.trim() !== "") {
    const trimmed = rawMealType.trim();
    if (!isMealType(trimmed)) {
      return Response.json(
        { error: "mealType 参数应为 breakfast / lunch / dinner / snack" },
        { status: 400 },
      );
    }
    mealType = trimmed;
  }

  const meals = await getRecentMeals(session.user.id, date, { days, mealType });
  return Response.json({ date, days, meals });
}
