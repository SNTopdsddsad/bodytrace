/**
 * POST /api/v1/admin/food-submissions/:id/approve
 * 后台管理接口：管理员审阅并可选微调候选食物后，正式发布入公共参考库（source = 'community'）。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import { invalidBody } from "@/lib/api-auth";
import { adminServiceErrorToResponse } from "@/services/admin";
import {
  FoodSubmissionReviewError,
  adminApproveSubmissionSchema,
  approveFoodSubmission,
} from "@/services/foods";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function POST(request: Request, { params }: Ctx) {
  const auth = await requireAdminAccess(request, { mutating: true });
  if (!auth.ok) return auth.response;

  const rawText = await request.text();
  let body: unknown = {};
  if (rawText.trim().length > 0) {
    try {
      body = JSON.parse(rawText);
    } catch {
      return adminJsonResponse({ error: "请求体必须为合法的 JSON 对象" }, 400);
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return adminJsonResponse({ error: "请求体必须为合法的 JSON 对象" }, 400);
    }
  }

  const parsed = adminApproveSubmissionSchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  const { id } = await params;
  try {
    const result = await approveFoodSubmission(id, parsed.data);
    if (!result) {
      return adminJsonResponse({ error: "待审核食物记录不存在" }, 404);
    }
    return adminJsonResponse(result);
  } catch (error) {
    if (error instanceof FoodSubmissionReviewError) {
      return adminJsonResponse(
        { error: error.message, code: error.code },
        error.httpStatus,
      );
    }
    return adminServiceErrorToResponse(error);
  }
}
