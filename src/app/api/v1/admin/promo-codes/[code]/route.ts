/**
 * PATCH /api/v1/admin/promo-codes/:code
 * 后台管理系统兑换码调整接口（修改核销上限、调整到期时间或立即作废）。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import { invalidBody } from "@/lib/api-auth";
import {
  adminPatchPromoCodeSchema,
  adminServiceErrorToResponse,
  updateAdminPromoCode,
} from "@/services/admin";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ code: string }> };

export async function PATCH(request: Request, { params }: Ctx) {
  const auth = await requireAdminAccess(request, { mutating: true });
  if (!auth.ok) return auth.response;

  const { code: rawCode } = await params;
  let decodedCode = rawCode;
  try {
    decodedCode = decodeURIComponent(rawCode);
  } catch {
    // 保留原始字符串交由校验
  }
  if (!decodedCode.trim()) {
    return adminJsonResponse({ error: "兑换码不能为空" }, 400);
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return adminJsonResponse({ error: "请求体必须为合法的 JSON 对象" }, 400);
  }

  const parsed = adminPatchPromoCodeSchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const promoCode = await updateAdminPromoCode(decodedCode, parsed.data);
    if (!promoCode) {
      return adminJsonResponse({ error: "兑换码不存在" }, 404);
    }
    return adminJsonResponse({ promoCode });
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}
