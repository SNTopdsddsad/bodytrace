/**
 * POST /api/v1/entitlement/apple-verify
 * 校验客户端 StoreKit 2 购买或恢复的 signedTransactionInfo JWS 凭证并更新会员权益。
 */
import { readAppleRequest } from "@/lib/apple-store";
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import {
  appleVerifyInputSchema,
  EntitlementError,
  storeEnvironmentForRequest,
  verifyApplePurchaseForUser,
} from "@/services/entitlement";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const body = await readAppleRequest(request, "verify");
  if (body instanceof Response) return body;
  const parsed = appleVerifyInputSchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  const headers = { "Cache-Control": "private, no-store" };
  try {
    const environment = storeEnvironmentForRequest(request);
    const snapshot = await verifyApplePurchaseForUser(session.user.id, session.session.id, parsed.data, environment);
    // 旧客户端会在任意成功响应后完结订单，不能把仅有审计流水的交易作为成功返回。
    if (snapshot.appleTransaction.recorded !== true) {
      return Response.json({
        code: "APPLE_TRANSACTION_NOT_RECORDED",
        error: "暂未确认本笔交易入账，请核对购买记录后重试。",
      }, { status: 422, headers });
    }
    return Response.json(snapshot, { headers });
  } catch (error) {
    if (error instanceof EntitlementError) {
      return Response.json(
        { code: error.code, error: error.message },
        { status: error.httpStatus, headers },
      );
    }
    // 数据库异常可能包含凭证摘要和账号信息，不记录原异常或返回给请求方。
    console.error("[BodyTrace] Apple 交易暂时无法核验");
    return Response.json({ error: "暂时无法核验购买，请稍后重试" }, { status: 503, headers });
  }
}
