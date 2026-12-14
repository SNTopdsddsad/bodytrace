/**
 * GET /api/v1/admin/overview?days=30
 * 后台管理系统首页运营总览（KPI 汇总 + 近 N 天每日新增注册与活跃记餐人数聚合趋势）。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import { invalidBody } from "@/lib/api-auth";
import {
  adminOverviewQuerySchema,
  adminServiceErrorToResponse,
  getAdminOverview,
} from "@/services/admin";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireAdminAccess(request);
  if (!auth.ok) return auth.response;

  const params = new URL(request.url).searchParams;
  const parsed = adminOverviewQuerySchema.safeParse({
    days: params.get("days") ?? undefined,
  });
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const overview = await getAdminOverview(parsed.data);
    return adminJsonResponse({ overview });
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}
