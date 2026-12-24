/**
 * POST /api/v1/ai/prefill-food
 * 新建/编辑自定义食物时的「按名称 + 品牌 AI 帮填」接口，返回每 100g 营养素参考值与常见单份克数。
 */
import { matchesAiAccount } from "@/lib/ai-request-account";
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import {
  aiGatewayErrorToResponse,
  bindAiPermission,
  prefillFoodForUser,
  prefillFoodInputSchema,
} from "@/services/ai";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session || !matchesAiAccount(request, session.user.id)) return unauthorized();
  const checkPermission = await bindAiPermission(session.user.id, session.session.id, request).catch(aiGatewayErrorToResponse);
  if (checkPermission instanceof Response) return checkPermission;

  const body = await request.json().catch(() => null);
  const parsed = prefillFoodInputSchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const result = await prefillFoodForUser({
      userId: session.user.id,
      checkPermission,
      name: (parsed.data.name ?? parsed.data.foodName ?? "").trim(),
      brand: parsed.data.brand,
    });
    return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    return aiGatewayErrorToResponse(error);
  }
}
