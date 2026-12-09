/**
 * 从单一数据源 src/lib/legal.ts 导出零外部依赖的静态《隐私政策》与《用户协议》HTML。
 *
 * 用法：
 *   npx tsx scripts/export-legal-html.ts <输出目录>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { renderStandaloneLegalHtml } from "../src/lib/legal";

const targetArg = process.argv[2];
if (!targetArg) {
  console.error("请指定静态 HTML 输出目录，例如：npx tsx scripts/export-legal-html.ts ../bodytrace_flutter/docs/legal_web");
  process.exit(1);
}

const outDir = resolve(process.cwd(), targetArg);
mkdirSync(outDir, { recursive: true });

const privacyPath = join(outDir, "privacy.html");
const termsPath = join(outDir, "terms.html");

writeFileSync(privacyPath, renderStandaloneLegalHtml("privacy"), "utf8");
writeFileSync(termsPath, renderStandaloneLegalHtml("terms"), "utf8");

console.log(`已导出静态协议页面：\n  - ${privacyPath}\n  - ${termsPath}`);
