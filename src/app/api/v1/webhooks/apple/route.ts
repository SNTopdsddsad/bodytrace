/**
 * POST /api/v1/webhooks/apple
 * Apple App Store Server Notifications V2 异步通知接收端点（JWS 离线证书链验签 + notificationUUID 幂等处理）。
 */
import { readAppleRequest } from "@/lib/apple-store";
import { invalidBody } from "@/lib/api-auth";
import {
  appleWebhookBodySchema,
  EntitlementError,
  handleAppleWebhookNotification,
} from "@/services/entitlement";

export async function POST(request: Request) {
  const body = await readAppleRequest(request);
  if (body instanceof Response) return body;
  const parsed = appleWebhookBodySchema.safeParse(body);
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const result = await handleAppleWebhookNotification(parsed.data.signedPayload);
    return Response.json(result);
  } catch (error) {
    if (error instanceof EntitlementError) {
      return Response.json(
        { code: error.code, error: error.message },
        { status: error.httpStatus },
      );
    }
    console.error("[BodyTrace] Apple Webhook 处理异常");
    return Response.json({ error: "Apple 通知暂时无法处理" }, { status: 500 });
  }
}
