/**
 * POST /api/v1/admin/food-submissions/:id/approve
 * 后台管理接口：管理员审阅并可选微调候选食物后，正式发布入公共参考库（source = 'community'）。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import { invalidBody } from "@/lib/api-auth";
import {
  adminApproveSubmissionSchema,
  approveFoodSubmission,
} from "@/services/foods";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  const auth = await requireAdminAccess(request, { mutating: true });
  if (!auth.ok) return auth.response;

  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  const parsed = adminApproveSubmissionSchema.safeParse(body ?? {});
  if (!parsed.success) return invalidBody(parsed.error);

  const result = await approveFoodSubmission(id, parsed.data);
  if (!result) {
    return adminJsonResponse({ error: "待审核食物记录不存在" }, 404);
  }
  return adminJsonResponse(result);
}
