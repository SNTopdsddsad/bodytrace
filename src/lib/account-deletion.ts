/**
 * 账号注销 7 天冷静期的纯时间与脱敏标识计算工具（不依赖数据库连接，便于单测复用）。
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

/**
 * 生成封存账号的脱敏手机号，释放原唯一号码供后续重新注册全新账号。
 * 长度严格控制在 bodytrace_user.phone_number varchar(64) 以内，并附带用户前缀防止同秒重注冲突。
 */
export function buildArchivedPhoneNumber(
  phoneNumber: string,
  userId: string,
  now: Date = new Date(),
): string {
  const unixSec = Math.floor(now.getTime() / 1000);
  const suffix = userId.replace(/[^a-zA-Z0-9]/g, "").slice(0, 8) || "0";
  const base = `${phoneNumber}__deleted_${unixSec}_${suffix}`;
  return base.slice(0, 64);
}

/**
 * 生成封存账号的内部不可投递占位邮箱，释放原唯一邮箱并符合 varchar(255) 约束。
 */
export function buildArchivedEmail(userId: string): string {
  const safeId = userId.slice(0, 200);
  return `deleted+${safeId}@deleted.bodytrace.invalid`;
}
