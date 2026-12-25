import { getSession, invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { todayStr } from "@/lib/date";
import { periodSchemas } from "@/lib/period";
import { erasePeriodJournal, getPeriodJournal, setPeriodEnabled, type PeriodMutationResult } from "@/services/period";

const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers: NO_STORE_HEADERS });
}

function mutationReply(result: PeriodMutationResult | undefined, failure: string) {
  if (!result) return reply({ error: failure }, 503);
  if (result.status === "unauthorized") return unauthorized();
  if (result.status === "conflict") return reply({ error: result.error, state: result.state }, 409);
  if (result.status === "invalid") return reply({ error: result.error }, 400);
  if (result.status === "not_found") return reply({ error: result.error }, 404);
  return reply(result.state);
}

export async function GET() {
  const session = await getSession();
  if (!session) return unauthorized();
  const state = await getPeriodJournal(session.user.id, todayStr()).catch(() => undefined);
  if (!state) return reply({ error: "生理期记录暂时不可用" }, 503);
  return reply(state);
}

export async function PATCH(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const today = todayStr();
  const parsed = periodSchemas(today).toggle.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);
  const result = await setPeriodEnabled(
    session.user.id,
    parsed.data.enabled,
    parsed.data.expectedRevision,
    today,
  ).catch(() => undefined);
  return mutationReply(result, "生理期设置暂时无法保存");
}

export async function DELETE(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const today = todayStr();
  const parsed = periodSchemas(today).eraseJournal.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);
  const result = await erasePeriodJournal(
    session.user.id,
    parsed.data.expectedRevision,
    today,
  ).catch(() => undefined);
  return mutationReply(result, "生理期记录暂时无法清除");
}
