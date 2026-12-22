/**
 * GET  /api/v1/ai/consent  查询当前用户云端 AI 数据处理知情同意状态
 * POST /api/v1/ai/consent  记录或撤回云端 AI 匿名处理知情同意（满足 Apple 5.1.2(i)）
 */
import { matchesAiAccount } from "@/lib/ai-request-account";
import { getSession, invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import {
  aiConsentInputSchema,
  readAiPermission,
  setAiConsentStatus,
} from "@/services/entitlement";

const headers = { "Cache-Control": "private, no-store" };

export async function GET(request: Request) {
  const session = await getSession();
  if (!session || !matchesAiAccount(request, session.user.id)) return unauthorized();

  const status = await readAiPermission(session.user.id, session.session.id);
  if (!status) return unauthorized();
  return Response.json({
    aiConsentGranted: status.granted,
    version: status.version,
    grantedAt: status.grantedAt,
  }, { headers });
}

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session || !matchesAiAccount(request, session.user.id)) return unauthorized();

  const permission = await readAiPermission(session.user.id, session.session.id);
  if (!permission) return unauthorized();
  const body = await request.json().catch(() => null);
  const parsed = aiConsentInputSchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  const result = await setAiConsentStatus(session.user.id, session.session.id, parsed.data, permission.revision);
  if (!result) return unauthorized();
  if (result === "conflict") {
    return Response.json({ error: "AI 授权状态已变化，请重新核对后再确认。" }, { status: 409, headers });
  }
  return Response.json(result, { headers });
}
