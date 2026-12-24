/**
 * DELETE /api/v1/account  提交当前账号注销申请（进入 7 天冷静期并立即作废全部会话）
 */
import { after } from "next/server";
import { requireSession, unauthorized } from "@/lib/api-auth";
import { requestAccountDeletion } from "@/services/account";

export async function DELETE(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const result = await requestAccountDeletion(session.user.id, new Date(), undefined, after);
  if (!result) return unauthorized();
  return Response.json(result, { headers: { "Cache-Control": "private, no-store" } });
}
