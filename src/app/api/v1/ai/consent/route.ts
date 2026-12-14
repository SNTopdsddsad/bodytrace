/**
 * GET  /api/v1/ai/consent  查询当前用户云端 AI 数据处理知情同意状态
 * POST /api/v1/ai/consent  记录或撤回云端 AI 匿名处理知情同意（满足 Apple 5.1.2(i)）
 */
import { getSession, invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import {
  aiConsentInputSchema,
  getAiConsentStatus,
  setAiConsentStatus,
} from "@/services/entitlement";

export async function GET() {
  const session = await getSession();
  if (!session) return unauthorized();

  const status = await getAiConsentStatus(session.user.id);
  return Response.json({
    aiConsentGranted: status.granted,
    version: status.version,
    grantedAt: status.grantedAt,
  });
}

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const body = await request.json().catch(() => ({}));
  const parsed = aiConsentInputSchema.safeParse(body ?? {});
  if (!parsed.success) return invalidBody(parsed.error);

  const result = await setAiConsentStatus(session.user.id, parsed.data);
  return Response.json(result);
}
