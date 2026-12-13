/** 仅由承担清理职责的常驻生产实例启动，开发、构建与边缘运行时均不执行。 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || process.env.NODE_ENV !== "production" ||
      process.env.NEXT_PHASE === "phase-production-build" || process.env.BODYTRACE_ARCHIVE_EXPIRED !== "1") return;
  const { archiveAllExpiredAccounts } = await import("@/services/account");
  const { scheduleAccountArchive } = await import("@/lib/account-archive-schedule");
  scheduleAccountArchive(archiveAllExpiredAccounts);
}
