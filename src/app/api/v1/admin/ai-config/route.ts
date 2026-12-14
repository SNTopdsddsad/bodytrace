/**
 * GET / PUT /api/v1/admin/ai-config
 * 后台管理系统 AI 运行时动态配置接口：
 * - 强制执行 requireAdminAccess 管理员鉴权（支持 Bearer <ADMIN_SECRET> 或 ADMIN_USER_IDS 会话）；
 * - GET 返回当前三级合并生效配置及脱敏密钥状态（绝不回显明文密钥或数据库密文）；
 * - PUT 支持局部更新（未传密钥保持原库内密文，传非空字符串 AES-256-GCM 加密更新，传 null/"" 清空回退 .env），并立即刷新进程缓存。
 */
import { invalidBody } from "@/lib/api-auth";
import {
  adminUpdateAiConfigSchema,
  aiConfigErrorToResponse,
  getAdminAiConfig,
  updateAdminAiConfig,
} from "@/services/ai-config";
import { requireAdminAccess } from "@/services/foods";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireAdminAccess(request);
  if (!auth.ok) return auth.response;

  try {
    const config = await getAdminAiConfig();
    return Response.json(
      { config },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return aiConfigErrorToResponse(error);
  }
}

export async function PUT(request: Request) {
  const auth = await requireAdminAccess(request, { mutating: true });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return Response.json(
      { ok: false, code: "AI_CONFIG_INVALID_INPUT", error: "请求体必须为合法的 JSON 对象" },
      { status: 400 },
    );
  }

  const parsed = adminUpdateAiConfigSchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const config = await updateAdminAiConfig(parsed.data, auth.actor);
    return Response.json(
      { config },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return aiConfigErrorToResponse(error);
  }
}
