/**
 * GET / PATCH / DELETE /api/v1/admin/food-references/:id
 * 后台管理系统公共食物参考库单条查询、字段纠错/加权更新与删除接口。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import { invalidBody } from "@/lib/api-auth";
import { adminServiceErrorToResponse } from "@/services/admin";
import {
  adminPatchFoodReferenceSchema,
  deleteAdminFoodReference,
  getAdminFoodReferenceById,
  parsePositiveIntId,
  updateAdminFoodReference,
} from "@/services/admin-food-references";

export const runtime = "nodejs";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, { params }: Ctx) {
  const auth = await requireAdminAccess(request);
  if (!auth.ok) return auth.response;

  const { id: rawId } = await params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return adminJsonResponse({ error: "参考库条目 ID 必须为正整数" }, 400);
  }

  try {
    const referenceFood = await getAdminFoodReferenceById(id);
    if (!referenceFood) {
      return adminJsonResponse({ error: "参考库食物条目不存在" }, 404);
    }
    return adminJsonResponse({ referenceFood });
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}

export async function PATCH(request: Request, { params }: Ctx) {
  const auth = await requireAdminAccess(request, { mutating: true });
  if (!auth.ok) return auth.response;

  const { id: rawId } = await params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return adminJsonResponse({ error: "参考库条目 ID 必须为正整数" }, 400);
  }

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return adminJsonResponse({ error: "请求体必须为合法的 JSON 对象" }, 400);
  }

  const parsed = adminPatchFoodReferenceSchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const referenceFood = await updateAdminFoodReference(id, parsed.data);
    if (!referenceFood) {
      return adminJsonResponse({ error: "参考库食物条目不存在" }, 404);
    }
    return adminJsonResponse({ referenceFood });
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}

export async function DELETE(request: Request, { params }: Ctx) {
  const auth = await requireAdminAccess(request, { mutating: true });
  if (!auth.ok) return auth.response;

  const { id: rawId } = await params;
  const id = parsePositiveIntId(rawId);
  if (id === null) {
    return adminJsonResponse({ error: "参考库条目 ID 必须为正整数" }, 400);
  }

  const forceParam = new URL(request.url).searchParams.get("force");
  const force = forceParam === "1" || forceParam === "true";

  try {
    const result = await deleteAdminFoodReference(id, { force });
    if (!result) {
      return adminJsonResponse({ error: "参考库食物条目不存在" }, 404);
    }
    return adminJsonResponse({ ok: true, ...result });
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}
