/**
 * GET /api/v1/admin/users?q=&accountStatus=all&tier=all&page=1&pageSize=20
 * 后台管理系统用户列表检索接口（包含完整手机号、账号状态与实时 Pro 权益视图）。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import { invalidBody } from "@/lib/api-auth";
import {
  adminListUsersQuerySchema,
  adminServiceErrorToResponse,
  listAdminUsers,
} from "@/services/admin";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireAdminAccess(request);
  if (!auth.ok) return auth.response;

  const params = new URL(request.url).searchParams;
  const parsed = adminListUsersQuerySchema.safeParse({
    q: params.get("q") ?? undefined,
    accountStatus: params.get("accountStatus") ?? undefined,
    tier: params.get("tier") ?? undefined,
    page: params.get("page") ?? undefined,
    pageSize: params.get("pageSize") ?? undefined,
  });
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const result = await listAdminUsers(parsed.data);
    return adminJsonResponse(result);
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}
