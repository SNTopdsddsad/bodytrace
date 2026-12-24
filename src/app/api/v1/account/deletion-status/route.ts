import { getDeletionStatus } from "@/services/account-purge";

/** 注销会话已失效。仅凭删除回执读取无身份信息的进度，绝不从 URL 或 Cookie 读取凭据。 */
export async function GET(request: Request) {
  const headers = { "Cache-Control": "private, no-store" };
  const token = /^Bearer ([a-zA-Z0-9_-]{43})$/i.exec(request.headers.get("authorization") ?? "")?.[1];
  try {
    const result = token && await getDeletionStatus(token);
    if (!result) return Response.json({ error: "回执无效或已过期" }, { status: 404, headers });
    return Response.json(result, { headers });
  } catch {
    return Response.json({ error: "暂时无法查询注销进度" }, { status: 503, headers });
  }
}
