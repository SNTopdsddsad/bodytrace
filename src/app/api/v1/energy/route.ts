import { getSession, invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { todayStr } from "@/lib/date";
import { energyConsentSchema, energySchemas } from "@/lib/energy";
import { changeEnergyConsent, energyStatus, getEnergyReport, syncEnergy } from "@/services/energy";

function reply(data: unknown) {
  return Response.json(data, { headers: { "Cache-Control": "private, no-store" } });
}

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return unauthorized();
  const params = new URL(request.url).searchParams;
  if (!params.size) return reply(await energyStatus(session.user.id));
  const today = todayStr();
  const parsed = energySchemas(today).range.safeParse(Object.fromEntries(params));
  if (!parsed.success) return invalidBody(parsed.error);
  return reply(await getEnergyReport(session.user.id, parsed.data.from, parsed.data.to, today));
}

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const parsed = energyConsentSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);
  const result = await changeEnergyConsent(session.user.id, parsed.data);
  if (result === "conflict") return Response.json({ error: "同步设置已变化，请重新确认" }, { status: 409 });
  return result ? reply(result) : unauthorized();
}

export async function PUT(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const parsed = energySchemas(todayStr()).batch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);
  // 驱动的异常可能包含 SQL 参数，禁止把健康数值带入框架异常日志。
  const result = await syncEnergy(session.user.id, parsed.data).catch(() => undefined);
  if (result === undefined) return Response.json({ error: "能量汇总暂时无法保存" }, { status: 503 });
  return result ? reply(result) : Response.json({ error: "同步授权已失效，请重新确认" }, { status: 409 });
}

export async function DELETE(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();
  const result = await changeEnergyConsent(session.user.id, "erase");
  return result ? reply(result) : unauthorized();
}
