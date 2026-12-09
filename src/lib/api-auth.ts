import { cache } from "react";
import { headers } from "next/headers";
import * as authModule from "@/lib/auth";
import type { Session } from "@/lib/auth";

/**
 * 会话守卫：返回会话或 null（API 调用方回 401，页面调用方跳登录）。
 * 用 React cache 按请求去重：同一请求里布局和页面多次调用只查一次数据库。
 * 已封存（deletedAt != null）或注销冷静期届满（>= 7 天）的账号统一拒绝。
 */
export const getSession = cache(async (): Promise<Session | null> => {
  const h = await headers();
  const session = await authModule.auth.api.getSession({ headers: h });
  if (!session) return null;
  if (typeof authModule.isSessionUserActive === "function") {
    const active = await authModule.isSessionUserActive(session.user.id);
    if (!active) return null;
  }
  return session;
});

function hasBearerAuthorization(headers: Headers): boolean {
  const authHeader = headers.get("authorization");
  return typeof authHeader === "string" && /^bearer\s+\S+/i.test(authHeader.trim());
}

/**
 * 带 CSRF 校验的守卫，给会改数据的方法（POST/PATCH/PUT/DELETE）用：
 * - 显式拒绝 Sec-Fetch-Site: cross-site 的跨站请求；
 * - 携带 Origin 时比对完整 origin（协议 + 主机 + 端口），防止同主机 http -> https 协议降级 CSRF；
 * - 依赖 Cookie 会话（携带 Cookie 且未显式提供 Authorization: Bearer <token>）的请求必须提供合法同源 Origin；
 * - 原生 App 携带 Authorization: Bearer <token> 且无 Origin 时正常放行。
 */
export async function requireSession(request: Request): Promise<Session | null> {
  const session = await getSession();
  if (!session) return null;

  const secFetchSite = request.headers.get("sec-fetch-site")?.trim().toLowerCase();
  if (secFetchSite === "cross-site") return null;

  const origin = request.headers.get("origin");
  const hasCookie = Boolean(request.headers.get("cookie")?.trim());
  const hasBearer = hasBearerAuthorization(request.headers);

  if (!origin) {
    if (hasCookie && !hasBearer) return null;
    return session;
  }

  try {
    const allowedOrigin = new URL(
      process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
    ).origin;
    if (new URL(origin).origin !== allowedOrigin) return null;
  } catch {
    return null; // Origin 不是合法 URL，按可疑处理
  }
  return session;
}

export function unauthorized(): Response {
  return Response.json({ error: "未登录" }, { status: 401 });
}

/** 把 zod 校验失败转成 400 响应，避免每个接口重复写。 */
export function invalidBody(error: {
  issues: { message: string; path: (string | number | symbol)[] }[];
}): Response {
  const first = error.issues[0];
  return Response.json(
    { error: first ? `${first.path.join(".")}: ${first.message}` : "参数不合法" },
    { status: 400 },
  );
}
