/**
 * POST /api/v1/entitlement/apple-verify
 * 校验客户端 StoreKit 2 购买或恢复的 signedTransactionInfo JWS 凭证并更新会员权益。
 */
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import {
  appleVerifyInputSchema,
  EntitlementError,
  verifyApplePurchaseForUser,
} from "@/services/entitlement";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const parsed = appleVerifyInputSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const snapshot = await verifyApplePurchaseForUser(session.user.id, parsed.data);
    return Response.json(snapshot);
  } catch (error) {
    if (error instanceof EntitlementError) {
      return Response.json(
        { code: error.code, error: error.message },
        { status: error.httpStatus },
      );
    }
    throw error;
  }
}
