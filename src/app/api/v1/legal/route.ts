/**
 * GET /api/v1/legal  公开免登录获取最新《隐私政策》与《用户协议》结构化正文
 */
import { getLegalApiPayload } from "@/lib/legal";

export async function GET() {
  return Response.json(getLegalApiPayload(), {
    headers: {
      "Cache-Control": "public, max-age=300, stale-while-revalidate=600",
    },
  });
}
