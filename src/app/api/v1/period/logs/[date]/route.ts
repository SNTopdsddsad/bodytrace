import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { todayStr } from "@/lib/date";
import { isPeriodDate, periodSchemas } from "@/lib/period";
import { upsertPeriodLog } from "@/services/period";

type Context = { params: Promise<{ date: string }> };
const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers: NO_STORE_HEADERS });
}

export async function PUT(request: Request, { params }: Context) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const today = todayStr();
  const { date } = await params;
  if (!isPeriodDate(date) || date > today) {
    return reply({ error: "业务日期无效或晚于今天" }, 400);
  }
  const parsed = periodSchemas(today).upsertLog.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);
  const result = await upsertPeriodLog(session.user.id, date, parsed.data, today).catch(() => undefined);
  if (!result) return reply({ error: "当日感受暂时无法保存" }, 503);
  if (result.status === "unauthorized") return unauthorized();
  if (result.status === "conflict") return reply({ error: result.error, state: result.state }, 409);
  if (result.status === "invalid") return reply({ error: result.error }, 400);
  if (result.status === "not_found") return reply({ error: result.error }, 404);
  return reply(result.state);
}
