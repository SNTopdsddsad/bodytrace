/**
 * GET /api/v1/buddy/widget-snapshot  供 iOS 静默推送与 WidgetKit 刷新拉取脱敏双人今日快照
 *
 * 支持两种受控鉴权：
 * 1. `X-Widget-Token`（存放在 iOS Shared Keychain 的受限令牌，仅能访问搭子小组件接口）；
 * 2. 常规登录会话（供主 App 前台同步复用）。
 */
import { getSession, unauthorized } from "@/lib/api-auth";
import { authenticateWidgetToken } from "@/services/devices";
import { getBuddyWidgetSnapshot } from "@/services/buddy";

export async function GET(request: Request) {
  const widgetAuth = await authenticateWidgetToken(request);
  let userId = widgetAuth?.userId ?? null;
  if (!userId) {
    const session = await getSession();
    userId = session?.user.id ?? null;
  }
  if (!userId) return unauthorized();

  const snapshot = await getBuddyWidgetSnapshot(userId);
  return Response.json({ snapshot });
}
