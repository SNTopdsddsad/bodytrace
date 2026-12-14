/**
 * POST /api/v1/admin/food-submissions/:id/reject
 * 后台管理接口：驳回低质或错误候选食物，保留 dedupeKey 防止重复刷入待审池。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import { invalidBody } from "@/lib/api-auth";
import {
  adminRejectSubmissionSchema,
  rejectFoodSubmission,
} from "@/services/foods";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  const auth = await requireAdminAccess(request, { mutating: true });
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  const parsed = adminRejectSubmissionSchema.safeParse(body ?? {});
  if (!parsed.success) return invalidBody(parsed.error);

  const submission = await rejectFoodSubmission(id, parsed.data.reviewNote);
  if (!submission) {
    return adminJsonResponse({ error: "待审核食物记录不存在" }, 404);
  }
  return adminJsonResponse({ submission });
}
