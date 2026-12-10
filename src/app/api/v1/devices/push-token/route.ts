/**
 * PUT    /api/v1/devices/push-token  注册或更新设备 APNs 令牌，并签发该设备受限 `widgetToken`
 * DELETE /api/v1/devices/push-token  退出登录/切服时注销设备推送令牌并吊销 `widgetToken`
 */
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { devicePushTokenDeleteSchema, devicePushTokenPutSchema } from "@/lib/buddy";
import { removeDevicePushToken, upsertDevicePushToken } from "@/services/devices";

export async function PUT(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const parsed = devicePushTokenPutSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);

  const registration = await upsertDevicePushToken(session.user.id, parsed.data);
  return Response.json({ device: registration });
}

export async function DELETE(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const rawBody = await request.json().catch(() => ({}));
  const parsed = devicePushTokenDeleteSchema.safeParse(rawBody ?? {});
  if (!parsed.success) return invalidBody(parsed.error);

  const removed = await removeDevicePushToken(session.user.id, parsed.data.deviceId);
  return Response.json({ ok: true, removed });
}
