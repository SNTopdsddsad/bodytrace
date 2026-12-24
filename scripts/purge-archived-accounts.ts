/** 旧版本已封存账号的一次性回填。默认只读，按目标库、账号和封存毫秒时间核对批次。 */
import { createHash } from "node:crypto";
import { asc, isNotNull } from "drizzle-orm";
import { db } from "@/db";
import { getMySqlConfig } from "@/db/connection";
import { user } from "@/db/schema";
import { purgeLegacyAccount } from "@/services/account";

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || (args.length && !/^--apply=[a-f0-9]{64}$/.test(args[0]))) {
    throw new Error("参数不合法");
  }
  const { host, port, database } = getMySqlConfig();
  const rows = await db.select({ id: user.id, deletedAt: user.deletedAt }).from(user)
    .where(isNotNull(user.deletedAt)).orderBy(asc(user.deletedAt), asc(user.id)).limit(100);
  if (!rows.length) {
    console.info("没有待回填的已封存账号。");
    return;
  }
  const digest = createHash("sha256").update(JSON.stringify([host, port, database, rows])).digest("hex");
  console.info("历史封存回填批次", {
    database, count: rows.length, first: rows[0].deletedAt, last: rows.at(-1)?.deletedAt, digest,
  });
  if (!args.length) {
    console.info("仅预览。核对目标、备份和数据范围后用 --apply=<批次摘要> 显式执行。");
    return;
  }
  if (args[0] !== "--apply=" + digest) throw new Error("批次已变化");
  let deleted = 0;
  for (const row of rows) {
    if (!row.deletedAt || !await purgeLegacyAccount(row.id, row.deletedAt)) throw new Error("封存状态已变化");
    deleted++;
  }
  console.info("已删除历史封存账号，外部对象交由常驻任务清理。完成数量", deleted);
}

main().catch(() => {
  console.error("历史回填未完成。请核对参数、目标库、迁移状态，重新预览剩余批次。");
  process.exitCode = 1;
}).finally(() => db.$client.end());
