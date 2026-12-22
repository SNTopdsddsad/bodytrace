/**
 * GET /api/v1/buddy/widget-snapshot  供 iOS 静默推送与 WidgetKit 刷新拉取脱敏双人今日快照
 *
 * 支持两种受控鉴权：
 * 1. `X-Widget-Token`（存放在 iOS Shared Keychain 的受限令牌，仅能访问搭子小组件接口）；
 * 2. 常规登录会话（供主 App 前台同步复用）。
 */
import { getSession, unauthorized } from "@/lib/api-auth";
import { authenticateWidgetToken } from "@/services/devices";
import { BuddyServiceError, getBuddyWidgetSnapshot } from "@/services/buddy";

export async function GET(request: Request) {
  const widgetAuth = await authenticateWidgetToken(request);
  if (request.headers.has("x-widget-token") && !widgetAuth) return unauthorized();
  let userId = widgetAuth?.userId ?? null;
  if (!userId) {
    const session = await getSession();
    userId = session?.user.id ?? null;
  }
  if (!userId) return unauthorized();

  try {
    const snapshot = await getBuddyWidgetSnapshot(userId);
    if (widgetAuth) {
      const current = await authenticateWidgetToken(request);
      if (!current || current.userId !== userId || current.deviceId !== widgetAuth.deviceId ||
          current.tokenHash !== widgetAuth.tokenHash) return unauthorized();
    }
    return Response.json({ snapshot }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (error) {
    if (error instanceof BuddyServiceError) {
      return Response.json({ error: error.message, code: error.code }, { status: error.status });
    }
    throw error;
  }
}
