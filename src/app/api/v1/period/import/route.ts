import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { todayStr } from "@/lib/date";
import { periodSchemas } from "@/lib/period";
import { importPeriodJournal } from "@/services/period";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers: NO_STORE_HEADERS });
}

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const today = todayStr();
  const parsed = periodSchemas(today).importJournal.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);
  const result = await importPeriodJournal(session.user.id, parsed.data, today).catch(() => undefined);
  if (!result) return reply({ error: "生理期记录暂时无法迁移" }, 503);
  if (result.status === "unauthorized") return unauthorized();
  if (result.status === "conflict") return reply({ error: result.error, state: result.state }, 409);
  if (result.status === "invalid") return reply({ error: result.error }, 400);
  if (result.status === "not_found") return reply({ error: result.error }, 404);
  return reply(result.state);
}
