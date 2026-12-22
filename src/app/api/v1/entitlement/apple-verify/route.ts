/**
 * POST /api/v1/entitlement/apple-verify
 * 校验客户端 StoreKit 2 购买或恢复的 signedTransactionInfo JWS 凭证并更新会员权益。
 */
import { readAppleRequest } from "@/lib/apple-store";
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import {
  appleVerifyInputSchema,
  EntitlementError,
  verifyApplePurchaseForUser,
} from "@/services/entitlement";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const body = await readAppleRequest(request);
  if (body instanceof Response) return body;
  const parsed = appleVerifyInputSchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const snapshot = await verifyApplePurchaseForUser(session.user.id, session.session.id, parsed.data);
    return Response.json(snapshot, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof EntitlementError) {
      return Response.json(
        { code: error.code, error: error.message },
        { status: error.httpStatus },
      );
    }
    // 数据库异常可能包含凭证摘要和账号信息，不记录原异常或返回给请求方。
    console.error("[BodyTrace] Apple 交易暂时无法核验");
    return Response.json({ error: "暂时无法核验购买，请稍后重试" }, { status: 503 });
  }
}
