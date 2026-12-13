/** 实例重启时补跑，到期检查结束后再安排下一轮，避免慢查询导致任务重叠。 */
export function scheduleAccountArchive(archive: () => Promise<number>) {
  async function run() {
    try {
      const count = await archive();
      if (count > 0) console.info("已封存到期账号，数量", count);
    } catch {
      // 数据库异常可能包含个人信息，日志只保留任务状态。
      console.error("到期账号封存未全部完成，请检查数据库和迁移状态，下一轮将重试");
    } finally {
      setTimeout(run, 60 * 60 * 1000).unref();
    }
  }
  void run();
}
