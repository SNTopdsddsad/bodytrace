/**
 * POST /api/v1/admin/ai-config/test
 * 后台管理系统 AI 模型连通性轻量探测接口：
 * - 强制执行 requireAdminAccess 管理员鉴权与严格防 SSRF URL 校验；
 * - 未传 apiKey 时自动复用当前生效的库内或环境变量密钥，方便不重填密钥直接测试新模型；
 * - 发送极轻量 max_tokens=16 探测请求并返回 { ok, target, endpoint, model, latencyMs } 或脱敏中文错误原因。
 */
import { invalidBody } from "@/lib/api-auth";
import {
  adminTestAiConfigSchema,
  aiConfigErrorToResponse,
  probeAiModelConnectivity,
} from "@/services/ai-config";
import { requireAdminAccess } from "@/services/foods";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = await requireAdminAccess(request, { mutating: true });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json(
      { ok: false, code: "AI_CONFIG_INVALID_INPUT", error: "请求体必须为合法的 JSON 对象" },
      { status: 400 },
    );
  }

  const parsed = adminTestAiConfigSchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const result = await probeAiModelConnectivity(parsed.data);
    return Response.json(result.body, {
      status: result.status,
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return aiConfigErrorToResponse(error);
  }
}
