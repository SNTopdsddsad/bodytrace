/**
 * GET /api/v1/admin/food-submissions?status=pending&sort=popular&limit=50
 * 预留后台管理接口：按提交热度或时间查看待审核的众包包装食品候选池。
 */
import { invalidBody } from "@/lib/api-auth";
import {
  adminListSubmissionsQuerySchema,
  listFoodSubmissions,
  requireAdminAccess,
} from "@/services/foods";

export async function GET(request: Request) {
  const auth = await requireAdminAccess(request);
  if (!auth.ok) return auth.response;

  const params = new URL(request.url).searchParams;
  const parsed = adminListSubmissionsQuerySchema.safeParse({
    status: params.get("status") ?? undefined,
    sort: params.get("sort") ?? undefined,
    limit: params.get("limit") ?? undefined,
  });
  if (!parsed.success) return invalidBody(parsed.error);

  const submissions = await listFoodSubmissions(parsed.data);
  return Response.json({ submissions });
}
