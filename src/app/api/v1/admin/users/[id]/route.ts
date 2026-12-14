/**
 * GET /api/v1/admin/users/:id
 * 后台管理系统单用户运营详情（含完整手机号、注销倒计时、Pro 权益、当日 AI 配额、近期订阅审计，不含个人健康明细）。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import {
  adminServiceErrorToResponse,
  getAdminUserDetail,
} from "@/services/admin";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  const auth = await requireAdminAccess(request);
  if (!auth.ok) return auth.response;

  const { id } = await params;
  if (!id || !id.trim()) {
    return adminJsonResponse({ error: "用户编号不能为空" }, 400);
  }

  try {
    const detail = await getAdminUserDetail(id);
    if (!detail) {
      return adminJsonResponse({ error: "目标用户不存在" }, 404);
    }
    return adminJsonResponse(detail);
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}
