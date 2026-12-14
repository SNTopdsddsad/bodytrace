/**
 * POST /api/v1/admin/users/:id/entitlement
 * 后台管理系统人工发放、顺延或撤销用户 BodyTrace Pro 权益（同步写入审计账本）。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import { invalidBody } from "@/lib/api-auth";
import {
  adminServiceErrorToResponse,
  adminUpdateUserEntitlementSchema,
  applyAdminUserEntitlement,
} from "@/services/admin";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  const auth = await requireAdminAccess(request, { mutating: true });
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!id || !id.trim()) {
    return adminJsonResponse({ error: "用户编号不能为空" }, 400);
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return adminJsonResponse({ error: "请求体必须为合法的 JSON 对象" }, 400);
  }

  const parsed = adminUpdateUserEntitlementSchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const result = await applyAdminUserEntitlement(id, parsed.data, auth.actor);
    return adminJsonResponse(result);
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}
