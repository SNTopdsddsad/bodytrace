/**
 * GET / POST /api/v1/admin/food-references
 * 后台管理系统公共食物参考库（bodytrace_food_reference）分页检索与新增接口。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import { invalidBody } from "@/lib/api-auth";
import { adminServiceErrorToResponse } from "@/services/admin";
import {
  adminCreateFoodReferenceSchema,
  adminListFoodReferencesQuerySchema,
  createAdminFoodReference,
  listAdminFoodReferences,
} from "@/services/admin-food-references";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireAdminAccess(request);
  if (!auth.ok) return auth.response;

  const params = new URL(request.url).searchParams;
  const parsed = adminListFoodReferencesQuerySchema.safeParse({
    q: params.get("q") ?? undefined,
    source: params.get("source") ?? undefined,
    category: params.get("category") ?? undefined,
    sort: params.get("sort") ?? undefined,
    page: params.get("page") ?? undefined,
    pageSize: params.get("pageSize") ?? undefined,
  });
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const result = await listAdminFoodReferences(parsed.data);
    return adminJsonResponse(result);
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}

export async function POST(request: Request) {
  const auth = await requireAdminAccess(request, { mutating: true });
  if (!auth.ok) return auth.response;

  const body = await request.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return adminJsonResponse({ error: "请求体必须为合法的 JSON 对象" }, 400);
  }

  const parsed = adminCreateFoodReferenceSchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const referenceFood = await createAdminFoodReference(parsed.data);
    return adminJsonResponse({ referenceFood }, 201);
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}
