/**
 * GET /api/v1/admin/me
 * 后台管理系统登录态与管理员身份探测接口：
 * - 未登录或令牌无效返回 401；
 * - 已登录但不在 ADMIN_USER_IDS 白名单内返回 403；
 * - 校验通过返回当前管理员标识、鉴权模式及会话用户基础信息。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireAdminAccess(request);
  if (!auth.ok) return auth.response;

  return adminJsonResponse({
    admin: {
      actor: auth.actor,
      authMode: auth.authMode,
      user: auth.user,
    },
  });
}
