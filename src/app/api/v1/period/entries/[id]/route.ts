import { z } from "zod";
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { todayStr } from "@/lib/date";
import { periodSchemas } from "@/lib/period";
import { deletePeriodEntry } from "@/services/period";

type Context = { params: Promise<{ id: string }> };
const NO_STORE_HEADERS = { "Cache-Control": "private, no-store" };

function reply(data: unknown, status = 200) {
  return Response.json(data, { status, headers: NO_STORE_HEADERS });
}

export async function DELETE(request: Request, { params }: Context) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) {
    return reply({ error: "经期编号不合法" }, 400);
  }
  const normalizedId = id.toLowerCase();
  const today = todayStr();
  const parsed = periodSchemas(today).deleteEntry.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);
  const result = await deletePeriodEntry(
    session.user.id,
    normalizedId,
    parsed.data.expectedRevision,
    today,
  ).catch(() => undefined);
  if (!result) return reply({ error: "经期记录暂时无法删除" }, 503);
  if (result.status === "unauthorized") return unauthorized();
  if (result.status === "conflict") return reply({ error: result.error, state: result.state }, 409);
  if (result.status === "invalid") return reply({ error: result.error }, 400);
  if (result.status === "not_found") return reply({ error: result.error }, 404);
  return reply(result.state);
}
