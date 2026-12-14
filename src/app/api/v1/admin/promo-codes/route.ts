/**
 * GET / POST /api/v1/admin/promo-codes
 * 后台管理系统 Pro 兑换码列表查询与单码/批量生成接口。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import { invalidBody } from "@/lib/api-auth";
import {
  adminCreatePromoCodesSchema,
  adminListPromoCodesQuerySchema,
  adminServiceErrorToResponse,
  createAdminPromoCodes,
  listAdminPromoCodes,
} from "@/services/admin";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireAdminAccess(request);
  if (!auth.ok) return auth.response;

  const params = new URL(request.url).searchParams;
  const parsed = adminListPromoCodesQuerySchema.safeParse({
    q: params.get("q") ?? undefined,
    status: params.get("status") ?? undefined,
    grantPlan: params.get("grantPlan") ?? undefined,
    page: params.get("page") ?? undefined,
    pageSize: params.get("pageSize") ?? undefined,
  });
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const result = await listAdminPromoCodes(parsed.data);
    return adminJsonResponse(result);
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminAccess(request, { mutating: true });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return adminJsonResponse({ error: "请求体必须为合法的 JSON 对象" }, 400);
  }

  const parsed = adminCreatePromoCodesSchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const promoCodes = await createAdminPromoCodes(parsed.data);
    return adminJsonResponse({ promoCodes }, 201);
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}
