/**
 * POST /api/v1/entitlement/redeem
 * 核销 BodyTrace Pro 兑换码（事务行锁防并发超领与同码重复核销），成功后返回最新权益与配额快照。
 */
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import {
  APP_TRANSACTION_HEADER,
  EntitlementError,
  redeemPromoCodeForUser,
  redeemPromoCodeSchema,
} from "@/services/entitlement";

export async function POST(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  if (request.headers.has(APP_TRANSACTION_HEADER)) {
    return Response.json({ code: "STORE_ENVIRONMENT_MISMATCH", error: "沙盒不支持兑换码" }, { status: 400 });
  }
  const parsed = redeemPromoCodeSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const snapshot = await redeemPromoCodeForUser(session.user.id, parsed.data.code);
    return Response.json(snapshot, { headers: { "Cache-Control": "private, no-store" } });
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
