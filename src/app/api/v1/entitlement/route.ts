/**
 * GET /api/v1/entitlement
 * 获取当前用户的 BodyTrace Pro 会员状态、今日 AI 识图/文本配额余量、功能阈值与云端 AI 知情同意状态。
 */
import { getSession, unauthorized } from "@/lib/api-auth";
import { EntitlementError, getEntitlementSnapshotForUser, storeEnvironmentForRequest } from "@/services/entitlement";

export async function GET(request: Request) {
  const session = await getSession();
  if (!session) return unauthorized();

  const headers = { "Cache-Control": "private, no-store" };
  try {
    const environment = storeEnvironmentForRequest(request);
    const snapshot = await getEntitlementSnapshotForUser(session.user.id, environment);
    return Response.json(snapshot, { headers });
  } catch (error) {
    if (error instanceof EntitlementError) {
      return Response.json({ code: error.code, error: error.message }, { status: error.httpStatus, headers });
    }
    return Response.json({ error: "暂时无法核对权益，请稍后重试" }, { status: 503, headers });
  }
}
