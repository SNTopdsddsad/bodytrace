/**
 * 后台管理系统统一鉴权与响应工具：
 * 1. 支持服务间携带 `Authorization: Bearer <ADMIN_SECRET>`（常量时间比对）；
 * 2. 支持已登录管理员会话（`session.user.id` 位于环境变量 `ADMIN_USER_IDS` 逗号分隔白名单内，
 *    写操作沿用 `requireSession` 同源 Origin / CSRF 校验）；
 * 3. 管理端响应默认附带 `Cache-Control: no-store`，避免敏感运营数据被缓存。
 */
import { timingSafeEqual } from "node:crypto";
import { getSession, requireSession } from "@/lib/api-auth";

export type AdminAuthUser = {
  id: string;
  name: string;
  email: string;
  phoneNumber: string | null;
};

export type AdminAuthSuccess = {
  ok: true;
  actor: string;
  authMode: "secret" | "session";
  user: AdminAuthUser | null;
};

export type AdminAuthFailure = {
  ok: false;
  response: Response;
};

export type AdminAuthResult = AdminAuthSuccess | AdminAuthFailure;

export function safeSecretEquals(expected: string, actual: string): boolean {
  const expectedBuf = Buffer.from(expected, "utf8");
  const actualBuf = Buffer.from(actual, "utf8");
  if (expectedBuf.length !== actualBuf.length) return false;
  return timingSafeEqual(expectedBuf, actualBuf);
}

export function parseAdminUserIds(raw: string | undefined): Set<string> {
  return new Set(
    (raw ?? "")
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean),
  );
}

export function adminJsonResponse(data: unknown, status = 200): Response {
  return Response.json(data, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}

export async function requireAdminAccess(
  request: Request,
  options?: { mutating?: boolean },
): Promise<AdminAuthResult> {
  const adminSecret = process.env.ADMIN_SECRET?.trim();
  const authHeader = request.headers.get("authorization")?.trim() ?? "";
  if (adminSecret && /^bearer\s+/i.test(authHeader)) {
    const token = authHeader.replace(/^bearer\s+/i, "").trim();
    if (token && safeSecretEquals(adminSecret, token)) {
      return {
        ok: true,
        actor: "admin_secret",
        authMode: "secret",
        user: null,
      };
    }
  }

  const adminUserIds = parseAdminUserIds(process.env.ADMIN_USER_IDS);
  if (adminUserIds.size > 0) {
    const session = options?.mutating ? await requireSession(request) : await getSession();
    if (!session) {
      return {
        ok: false,
        response: adminJsonResponse({ error: "未登录或管理员令牌无效" }, 401),
      };
    }
    if (adminUserIds.has(session.user.id)) {
      return {
        ok: true,
        actor: session.user.id,
        authMode: "session",
        user: {
          id: session.user.id,
          name: session.user.name,
          email: session.user.email,
          phoneNumber: session.user.phoneNumber ?? null,
        },
      };
    }
    return {
      ok: false,
      response: adminJsonResponse({ error: "无管理员访问权限" }, 403),
    };
  }

  return {
    ok: false,
    response: adminJsonResponse({ error: "需要有效的管理员认证凭据" }, 401),
  };
}
