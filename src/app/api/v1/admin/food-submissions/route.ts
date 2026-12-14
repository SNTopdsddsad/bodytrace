/**
 * GET /api/v1/admin/food-submissions?status=pending&sort=popular&q=&page=1&pageSize=50
 * 后台管理接口：按提交热度或时间分页检索待审核众包包装食品候选池，同时返回各状态计数。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import { invalidBody } from "@/lib/api-auth";
import {
  adminListSubmissionsQuerySchema,
  listFoodSubmissionsPage,
} from "@/services/foods";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireAdminAccess(request);
  if (!auth.ok) return auth.response;

  const params = new URL(request.url).searchParams;
  const parsed = adminListSubmissionsQuerySchema.safeParse({
    status: params.get("status") ?? undefined,
    sort: params.get("sort") ?? undefined,
    q: params.get("q") ?? undefined,
    page: params.get("page") ?? undefined,
    pageSize: params.get("pageSize") ?? undefined,
    limit: params.get("limit") ?? undefined,
  });
  if (!parsed.success) return invalidBody(parsed.error);

  const result = await listFoodSubmissionsPage(parsed.data);
  return adminJsonResponse(result);
}
