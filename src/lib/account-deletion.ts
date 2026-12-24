/**
 * 账号注销 7 天冷静期的时间计算工具（不依赖数据库连接，便于单测复用）。
 */

export const ACCOUNT_DELETION_GRACE_DAYS = 7;
export const ACCOUNT_DELETION_GRACE_MS = ACCOUNT_DELETION_GRACE_DAYS * 24 * 60 * 60 * 1000;

export function computeAccountDeletionEffectiveAt(deletionRequestedAt: Date): Date {
  return new Date(deletionRequestedAt.getTime() + ACCOUNT_DELETION_GRACE_MS);
}

export function isAccountDeletionExpired(
  deletionRequestedAt: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!deletionRequestedAt) return false;
  return now.getTime() - deletionRequestedAt.getTime() >= ACCOUNT_DELETION_GRACE_MS;
}

export function isAccountDeletionWithinGrace(
  deletionRequestedAt: Date | null | undefined,
  deletedAt: Date | null | undefined,
  now: Date = new Date(),
): boolean {
  if (deletedAt != null || !deletionRequestedAt) return false;
  const elapsed = now.getTime() - deletionRequestedAt.getTime();
  return elapsed >= 0 && elapsed < ACCOUNT_DELETION_GRACE_MS;
}
