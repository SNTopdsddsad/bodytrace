import Link from "next/link";
import { AlertTriangle, ChevronLeft, ChevronRight } from "lucide-react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { cn } from "@/lib/utils";

export function AdminMigrationNotice({
  pageTitle,
  subtitle = "BodyTrace 内部运营与治理工作台",
}: {
  pageTitle: string;
  subtitle?: string;
}) {
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{pageTitle}</h1>
        <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>
      </div>
      <Card className="border-destructive/35">
        <CardHeader>
          <div className="flex items-center gap-2 text-destructive">
            <AlertTriangle className="size-5 shrink-0" aria-hidden />
            <CardTitle>目标数据库存在尚未应用的后台迁移</CardTitle>
          </div>
          <CardDescription>
            当前连接的 MySQL 尚未创建 Pro 会员权益、兑换码、订阅审计、众包审核池或云端 AI 动态配置表（对应迁移{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
              0022_food_ai_pro_entitlement.sql
            </code>{" "}
            与{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">
              0023_ai_runtime_config.sql
            </code>
            ）。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-2 text-sm text-muted-foreground">
          <p>
            请在备份并核对目标数据库后，在项目根目录执行{" "}
            <code className="rounded bg-muted px-1.5 py-0.5 font-mono text-xs text-foreground">
              npm run db:migrate
            </code>
            ，完成后刷新本页即可加载完整运营数据。
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

export function AdminPagination({
  page,
  pageSize,
  total,
  buildHref,
}: {
  page: number;
  pageSize: number;
  total: number;
  buildHref: (nextPage: number) => string;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const hasPrev = safePage > 1;
  const hasNext = safePage < totalPages;
  const rawStart = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const endItem = Math.min(total, page * pageSize);
  const hasValidRange = total > 0 && rawStart <= endItem;

  return (
    <div className="flex flex-col items-center justify-between gap-3 border-t bg-muted/20 px-4 py-3 text-xs text-muted-foreground sm:flex-row">
      <p className="tabular-nums">
        共 <span className="font-medium text-foreground">{total}</span> 条记录
        {hasValidRange && (
          <>
            {" "}
            · 当前显示第{" "}
            <span className="font-medium text-foreground">
              {rawStart}–{endItem}
            </span>{" "}
            条
          </>
        )}
      </p>

      <nav aria-label="列表分页" className="flex items-center gap-2">
        {hasPrev ? (
          <Link
            href={buildHref(safePage - 1)}
            className="inline-flex h-8 items-center gap-1 rounded-lg border bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <ChevronLeft className="size-3.5" aria-hidden />
            <span>上一页</span>
          </Link>
        ) : (
          <span
            aria-disabled="true"
            className="inline-flex h-8 cursor-not-allowed items-center gap-1 rounded-lg border bg-muted/40 px-2.5 text-xs text-muted-foreground/60 select-none"
          >
            <ChevronLeft className="size-3.5" aria-hidden />
            <span>上一页</span>
          </span>
        )}

        <span className={cn("px-2 tabular-nums")}>
          第 <strong className="font-medium text-foreground">{safePage}</strong> /{" "}
          {totalPages} 页
        </span>

        {hasNext ? (
          <Link
            href={buildHref(safePage + 1)}
            className="inline-flex h-8 items-center gap-1 rounded-lg border bg-card px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
          >
            <span>下一页</span>
            <ChevronRight className="size-3.5" aria-hidden />
          </Link>
        ) : (
          <span
            aria-disabled="true"
            className="inline-flex h-8 cursor-not-allowed items-center gap-1 rounded-lg border bg-muted/40 px-2.5 text-xs text-muted-foreground/60 select-none"
          >
            <span>下一页</span>
            <ChevronRight className="size-3.5" aria-hidden />
          </span>
        )}
      </nav>
    </div>
  );
}
