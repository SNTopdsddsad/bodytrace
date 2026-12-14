/**
 * 站内安全回跳路径校验：
 * 仅放行 `/` 开头的同源相对路径，拦截外部 URL、`//` 协议相对地址、反斜杠绕过及登录页自循环。
 */
const DISALLOWED_AUTH_PREFIXES = [
  "/login",
  "/register",
  "/forgot-password",
  "/reset-password",
  "/admin/sign-in",
  "/admin/login",
] as const;

export function sanitizeInternalRedirect(
  raw: string | string[] | null | undefined,
  fallback = "/",
): string {
  const candidate = Array.isArray(raw) ? raw[0] : raw;
  if (typeof candidate !== "string") return fallback;

  const trimmed = candidate.trim();
  if (
    !trimmed.startsWith("/") ||
    trimmed.startsWith("//") ||
    trimmed.includes("\\") ||
    /[\u0000-\u001f\u007f]/.test(trimmed)
  ) {
    return fallback;
  }

  try {
    const parsed = new URL(trimmed, "http://bodytrace.local");
    if (parsed.origin !== "http://bodytrace.local") return fallback;

    const isAuthLoop = DISALLOWED_AUTH_PREFIXES.some(
      (prefix) => parsed.pathname === prefix || parsed.pathname.startsWith(`${prefix}/`),
    );
    if (isAuthLoop) return fallback;

    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return fallback;
  }
}
