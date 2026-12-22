/**
 * PUT    /api/v1/devices/push-token  注册或更新设备 APNs 令牌，并签发该设备受限 `widgetToken`
 * DELETE /api/v1/devices/push-token  退出登录/切服时注销设备推送令牌并吊销 `widgetToken`
 */
import { invalidBody, requireSession, unauthorized } from "@/lib/api-auth";
import { devicePushTokenDeleteSchema, devicePushTokenPutSchema, optionalBuddyBody } from "@/lib/buddy";
import { DeviceRegistrationError, removeDevicePushToken, upsertDevicePushToken } from "@/services/devices";

export async function PUT(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const parsed = devicePushTokenPutSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const registration = await upsertDevicePushToken(session.user.id, parsed.data, session.session.id);
    return Response.json({ device: registration }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof DeviceRegistrationError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
    throw error;
  }
}

export async function DELETE(request: Request) {
  const session = await requireSession(request);
  if (!session) return unauthorized();

  const parsed = devicePushTokenDeleteSchema.safeParse(await optionalBuddyBody(request));
  if (!parsed.success) return invalidBody(parsed.error);

  try {
    const removed = await removeDevicePushToken(session.user.id, parsed.data.deviceId, session.session.id);
    return Response.json({ ok: true, removed });
  } catch (error) {
    if (error instanceof DeviceRegistrationError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
    throw error;
  }
}
