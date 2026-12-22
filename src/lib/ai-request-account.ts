/** 旧网页标签可能仍然显示上一账号。此头只做比对，授权与数据归属始终由后端会话决定。 */
export const AI_EXPECTED_USER = "X-BodyTrace-Expected-User";

export function encodeAiAccount(userId: string): string | null {
  // user.id 最多 255 个字符。非 ASCII 字符按 UTF-8 百分号编码，四字节字符最多占 12 位。
  if (!userId.trim() || userId.length > 510 || Array.from(userId).length > 255) return null;
  try {
    return encodeURIComponent(userId);
  } catch {
    return null;
  }
}

export function matchesAiAccount(request: Request, userId: string): boolean {
  const expected = request.headers.get(AI_EXPECTED_USER);
  return expected === null || (expected.length <= 255 * 12 && expected === encodeAiAccount(userId));
}
