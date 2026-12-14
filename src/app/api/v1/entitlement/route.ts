/**
 * GET /api/v1/entitlement
 * 获取当前用户的 BodyTrace Pro 会员状态、今日 AI 识图/文本配额余量、功能阈值与云端 AI 知情同意状态。
 */
import { getSession, unauthorized } from "@/lib/api-auth";
import { getEntitlementSnapshotForUser } from "@/services/entitlement";

export async function GET() {
  const session = await getSession();
  if (!session) return unauthorized();

  const snapshot = await getEntitlementSnapshotForUser(session.user.id);
  return Response.json(snapshot);
}
