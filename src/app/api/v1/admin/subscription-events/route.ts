/**
 * GET /api/v1/admin/subscription-events
 * 后台管理系统全局订阅、兑换码核销、Apple Webhook 与人工授权审计流水检索接口。
 */
import { adminJsonResponse, requireAdminAccess } from "@/lib/admin-auth";
import { invalidBody } from "@/lib/api-auth";
import {
  adminListSubscriptionEventsQuerySchema,
  adminServiceErrorToResponse,
  listAdminSubscriptionEvents,
} from "@/services/admin";

export const runtime = "nodejs";

export async function GET(request: Request) {
  const auth = await requireAdminAccess(request);
  if (!auth.ok) return auth.response;

  const params = new URL(request.url).searchParams;
  const parsed = adminListSubscriptionEventsQuerySchema.safeParse({
    userId: params.get("userId") ?? undefined,
    source: params.get("source") ?? undefined,
    eventType: params.get("eventType") ?? undefined,
    q: params.get("q") ?? undefined,
    page: params.get("page") ?? undefined,
    pageSize: params.get("pageSize") ?? undefined,
  });
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const result = await listAdminSubscriptionEvents(parsed.data);
    return adminJsonResponse(result);
  } catch (error) {
    return adminServiceErrorToResponse(error);
  }
}
