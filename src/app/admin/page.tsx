import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  ClipboardCheck,
  Crown,
  Database,
  ShieldCheck,
  Sparkles,
  Ticket,
  TrendingUp,
  Users,
} from "lucide-react";
import { AdminOverviewChart } from "@/components/admin/admin-overview-chart";
import { ALL_ADMIN_NAV_ITEMS } from "@/components/admin/admin-nav";
import { AdminOverviewToolbar } from "@/components/admin/admin-overview-toolbar";
import { Badge } from "@/components/ui/badge";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { requireAdminPageSession } from "@/lib/admin-auth";
import {
  adminOverviewQuerySchema,
  getAdminOverview,
  isMysqlSchemaNotMigratedError,
  type AdminOverviewResponse,
} from "@/services/admin";

function formatGeneratedTime(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("zh-CN", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

export default async function AdminOverviewPage({
  searchParams,
}: {
  searchParams: Promise<{ days?: string | string[] }>;
}) {
  await requireAdminPageSession();
  const rawParams = await searchParams;
  const rawDays = Array.isArray(rawParams.days) ? rawParams.days[0] : rawParams.days;

  const parsedQuery = adminOverviewQuerySchema.safeParse({ days: rawDays });
  const days = parsedQuery.success ? parsedQuery.data.days : 30;

  let overview: AdminOverviewResponse | null = null;
  let schemaNotMigrated = false;

  try {
    overview = await getAdminOverview({ days });
  } catch (error) {
    if (isMysqlSchemaNotMigratedError(error)) {
      schemaNotMigrated = true;
    } else {
      throw error;
    }
  }

  if (schemaNotMigrated || !overview) {
    return (
      <div className="space-y-6">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">运营数据总览</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            BodyTrace 内部运营与治理工作台
          </p>
        </div>
        <Card className="border-destructive/35">
          <CardHeader>
            <div className="flex items-center gap-2 text-destructive">
              <AlertTriangle className="size-5 shrink-0" aria-hidden />
              <CardTitle>目标数据库存在尚未应用的后台迁移</CardTitle>
            </div>
            <CardDescription>
              当前连接的 MySQL 尚未创建 Pro 会员权益、众包食物审核池或云端 AI 动态配置表（对应迁移{" "}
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

  const { kpis, dailySeries, timeZone } = overview;
  const windowNewUsers = dailySeries.reduce((sum, pt) => sum + pt.newUsers, 0);
  const totalWindowActive = dailySeries.reduce(
    (sum, pt) => sum + pt.activeMealUsers,
    0,
  );
  const peakMealActive = dailySeries.reduce(
    (max, pt) => Math.max(max, pt.activeMealUsers),
    0,
  );
  const avgMealActive =
    dailySeries.length > 0
      ? (totalWindowActive / dailySeries.length).toFixed(1)
      : "0.0";

  const dateRangeLabel =
    dailySeries.length > 0
      ? `${dailySeries[0].date} 至 ${dailySeries[dailySeries.length - 1].date}`
      : "暂无窗口";

  const shortcutModules = ALL_ADMIN_NAV_ITEMS.filter(
    (item) => item.href !== "/admin",
  );

  return (
    <div className="space-y-6">
      {/* 页面头部与范围切换栏 */}
      <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-semibold tracking-tight">
              运营数据总览
            </h1>
            <Badge
              variant={kpis.aiEnabled ? "secondary" : "destructive"}
              className="gap-1.5"
            >
              <span
                aria-hidden
                className={`size-1.5 rounded-full ${
                  kpis.aiEnabled ? "bg-primary" : "bg-destructive"
                }`}
              />
              {kpis.aiEnabled ? "云端 AI 运行中" : "云端 AI 已全局熔断"}
            </Badge>
          </div>
          <p className="text-xs leading-5 text-muted-foreground">
            业务日时区 <span className="font-mono">{timeZone}</span> · 数据刷新于{" "}
            <span className="font-mono">
              {formatGeneratedTime(overview.generatedAt, timeZone)}
            </span>
          </p>
        </div>
        <AdminOverviewToolbar currentDays={overview.days} />
      </div>

      {/* 4 组核心运营 KPI 卡片 */}
      <section
        aria-label="核心运营指标"
        className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4"
      >
        <Card size="sm">
          <CardHeader>
            <CardDescription>有效注册用户</CardDescription>
            <CardAction>
              <span className="flex size-8 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Users className="size-4" aria-hidden />
              </span>
            </CardAction>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {kpis.totalUsers.toLocaleString("zh-CN")}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            注销冷静期{" "}
            <span className="font-medium text-foreground tabular-nums">
              {kpis.pendingDeletionUsers}
            </span>{" "}
            人 · 已封存{" "}
            <span className="font-medium text-foreground tabular-nums">
              {kpis.archivedUsers}
            </span>{" "}
            人
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader>
            <CardDescription>近期新增注册</CardDescription>
            <CardAction>
              <span className="flex size-8 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <TrendingUp className="size-4" aria-hidden />
              </span>
            </CardAction>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              +{kpis.newUsers7d.toLocaleString("zh-CN")}
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                近 7 日
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            近 30 日累计新增{" "}
            <span className="font-medium text-foreground tabular-nums">
              +{kpis.newUsers30d.toLocaleString("zh-CN")}
            </span>{" "}
            人
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader>
            <CardDescription>当前有效 Pro 会员</CardDescription>
            <CardAction>
              <span className="flex size-8 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Crown className="size-4" aria-hidden />
              </span>
            </CardAction>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {kpis.activeProUsers.toLocaleString("zh-CN")}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            当前可核销兑换码{" "}
            <span className="font-medium text-foreground tabular-nums">
              {kpis.activePromoCodes.toLocaleString("zh-CN")}
            </span>{" "}
            个
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader>
            <CardDescription>待审核众包食物</CardDescription>
            <CardAction>
              <span className="flex size-8 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <ClipboardCheck className="size-4" aria-hidden />
              </span>
            </CardAction>
            <CardTitle className="text-2xl font-semibold tabular-nums">
              {kpis.pendingFoodSubmissions.toLocaleString("zh-CN")}
            </CardTitle>
          </CardHeader>
          <CardContent className="text-xs text-muted-foreground">
            公共参考库共{" "}
            <span className="font-medium text-foreground tabular-nums">
              {kpis.foodReferences.total.toLocaleString("zh-CN")}
            </span>{" "}
            条
          </CardContent>
        </Card>
      </section>

      {/* 主趋势图 + 右侧系统状态与数据治理摘要 */}
      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader className="border-b">
            <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
              <div>
                <CardTitle>近 {overview.days} 天新增与记餐活跃趋势</CardTitle>
                <CardDescription className="mt-0.5">
                  {dateRangeLabel} · 连续业务日补零统计（去重活跃人数）
                </CardDescription>
              </div>
              <div className="flex flex-wrap gap-3 text-xs text-muted-foreground">
                <span>
                  窗口新增{" "}
                  <strong className="font-semibold text-foreground tabular-nums">
                    {windowNewUsers}
                  </strong>{" "}
                  人
                </span>
                <span>
                  日均活跃{" "}
                  <strong className="font-semibold text-foreground tabular-nums">
                    {avgMealActive}
                  </strong>{" "}
                  人
                </span>
                <span>
                  单日峰值{" "}
                  <strong className="font-semibold text-foreground tabular-nums">
                    {peakMealActive}
                  </strong>{" "}
                  人
                </span>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <AdminOverviewChart data={dailySeries} />
          </CardContent>
        </Card>

        {/* 右侧：系统治理状态与参考库分布 */}
        <div className="flex flex-col gap-6">
          <Card size="sm">
            <CardHeader>
              <div className="flex items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2">
                  <Sparkles className="size-4 text-primary" aria-hidden />
                  <span>云端托管 AI 状态</span>
                </CardTitle>
                <Badge variant={kpis.aiEnabled ? "secondary" : "destructive"}>
                  {kpis.aiEnabled ? "运行中" : "已熔断"}
                </Badge>
              </div>
              <CardDescription>
                {kpis.aiEnabled
                  ? "当前正常承接客户端拍营养表/配料表识图与文本营养估算请求。"
                  : "全局紧急熔断开关已关闭，所有云端 AI 端点在扣减配额前统一返回 503。"}
              </CardDescription>
            </CardHeader>
          </Card>

          <Card size="sm" className="flex-1">
            <CardHeader>
              <CardTitle className="flex items-center gap-2">
                <Database className="size-4 text-primary" aria-hidden />
                <span>公共食物参考库构成</span>
              </CardTitle>
              <CardDescription>
                全站用户共享只读检索基准（共{" "}
                <span className="font-medium text-foreground tabular-nums">
                  {kpis.foodReferences.total.toLocaleString("zh-CN")}
                </span>{" "}
                条）
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div
                aria-hidden
                className="flex h-2.5 overflow-hidden rounded-full bg-muted"
              >
                {kpis.foodReferences.cfcd > 0 && (
                  <div
                    style={{ flexGrow: kpis.foodReferences.cfcd }}
                    className="min-w-1 bg-(--chart-1)"
                  />
                )}
                {kpis.foodReferences.curated > 0 && (
                  <div
                    style={{ flexGrow: kpis.foodReferences.curated }}
                    className="min-w-1 bg-(--chart-2)"
                  />
                )}
                {kpis.foodReferences.community > 0 && (
                  <div
                    style={{ flexGrow: kpis.foodReferences.community }}
                    className="min-w-1 bg-(--chart-3)"
                  />
                )}
              </div>

              <dl className="space-y-2.5 text-xs">
                <div className="flex items-center justify-between">
                  <dt className="flex items-center gap-2 text-muted-foreground">
                    <span
                      aria-hidden
                      className="size-2 rounded-full bg-(--chart-1)"
                    />
                    官方食物成分表（cfcd）
                  </dt>
                  <dd className="font-mono font-medium text-foreground tabular-nums">
                    {kpis.foodReferences.cfcd.toLocaleString("zh-CN")}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="flex items-center gap-2 text-muted-foreground">
                    <span
                      aria-hidden
                      className="size-2 rounded-full bg-(--chart-2)"
                    />
                    运营精选维护（curated）
                  </dt>
                  <dd className="font-mono font-medium text-foreground tabular-nums">
                    {kpis.foodReferences.curated.toLocaleString("zh-CN")}
                  </dd>
                </div>
                <div className="flex items-center justify-between">
                  <dt className="flex items-center gap-2 text-muted-foreground">
                    <span
                      aria-hidden
                      className="size-2 rounded-full bg-(--chart-3)"
                    />
                    众包审核入库（community）
                  </dt>
                  <dd className="font-mono font-medium text-foreground tabular-nums">
                    {kpis.foodReferences.community.toLocaleString("zh-CN")}
                  </dd>
                </div>
              </dl>

              <div className="rounded-xl border bg-muted/40 p-3 text-[11px] leading-5 text-muted-foreground">
                <div className="flex items-center gap-1.5 font-medium text-foreground">
                  <ShieldCheck className="size-3.5 text-primary" aria-hidden />
                  <span>健康隐私物理隔离已启用</span>
                </div>
                <p className="mt-0.5">
                  后台不读取单用户饮食记录明细、餐次照片、身体测量指标、补剂、力量训练与 HealthKit 能量数据。
                </p>
              </div>
            </CardContent>
          </Card>
        </div>
      </div>

      {/* 运营工作台模块矩阵（已开放模块可直达，后续阶段模块展示实时待办摘要） */}
      <section aria-label="运营模块概览" className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-muted-foreground">
            运营与治理模块入口
          </h2>
          <span className="text-xs text-muted-foreground">
            支持 <kbd className="rounded border bg-muted px-1 font-mono text-[10px]">⌘K</kbd> 快捷检索
          </span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {shortcutModules.map((mod) => {
            const metricBadge =
              mod.href === "/admin/food-submissions" && kpis.pendingFoodSubmissions > 0 ? (
                <Badge variant="default" className="tabular-nums">
                  {kpis.pendingFoodSubmissions} 待审
                </Badge>
              ) : mod.href === "/admin/promo-codes" ? (
                <Badge variant="outline" className="gap-1 tabular-nums">
                  <Ticket className="size-3" aria-hidden />
                  {kpis.activePromoCodes} 可用
                </Badge>
              ) : null;

            const inner = (
              <div className="flex h-full flex-col justify-between gap-3 rounded-2xl border bg-card p-4 transition-colors">
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-sm font-medium text-foreground">
                      {mod.title}
                    </span>
                    <div className="flex items-center gap-1.5">
                      {metricBadge}
                      {!mod.available && mod.stageHint && (
                        <Badge variant="secondary" className="text-[10px]">
                          {mod.stageHint}
                        </Badge>
                      )}
                      {mod.available && (
                        <ArrowRight
                          className="size-4 text-muted-foreground transition-transform group-hover/card-link:translate-x-0.5"
                          aria-hidden
                        />
                      )}
                    </div>
                  </div>
                  <p className="text-xs leading-5 text-muted-foreground">
                    {mod.description}
                  </p>
                </div>
              </div>
            );

            if (!mod.available) {
              return (
                <div key={mod.href} className="opacity-75">
                  {inner}
                </div>
              );
            }

            return (
              <Link
                key={mod.href}
                href={mod.href}
                className="group/card-link block rounded-2xl outline-none focus-visible:ring-2 focus-visible:ring-ring [&>div]:hover:border-primary/40 [&>div]:hover:bg-accent/25"
              >
                {inner}
              </Link>
            );
          })}
        </div>
      </section>
    </div>
  );
}
