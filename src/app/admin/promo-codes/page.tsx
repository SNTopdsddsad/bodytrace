import { redirect } from "next/navigation";
import { AdminPromoCodesManager } from "@/components/admin/admin-promo-codes-manager";
import {
  AdminMigrationNotice,
  AdminPagination,
} from "@/components/admin/admin-server-ui";
import { requireAdminPageSession } from "@/lib/admin-auth";
import {
  adminListPromoCodesQuerySchema,
  isMysqlSchemaNotMigratedError,
  listAdminPromoCodes,
} from "@/services/admin";

function firstParam(val: string | string[] | undefined): string | undefined {
  return Array.isArray(val) ? val[0] : val;
}

export default async function AdminPromoCodesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPageSession();
  const raw = await searchParams;
  const parsed = adminListPromoCodesQuerySchema.safeParse({
    q: firstParam(raw.q),
    status: firstParam(raw.status),
    grantPlan: firstParam(raw.grantPlan),
    page: firstParam(raw.page),
    pageSize: firstParam(raw.pageSize),
  });

  const query = parsed.success
    ? parsed.data
    : {
        q: "",
        status: "all" as const,
        grantPlan: "all" as const,
        page: 1,
        pageSize: 20,
      };

  const timeZone = process.env.APP_TIMEZONE ?? "Asia/Shanghai";

  let result: Awaited<ReturnType<typeof listAdminPromoCodes>> | null = null;
  let notMigrated = false;

  try {
    result = await listAdminPromoCodes(query);
  } catch (error) {
    if (isMysqlSchemaNotMigratedError(error)) {
      notMigrated = true;
    } else {
      throw error;
    }
  }

  if (notMigrated || !result) {
    return (
      <AdminMigrationNotice
        pageTitle="Pro 兑换码管理"
        subtitle="批量防混淆发码、自定义活动码与核销上限管理"
      />
    );
  }

  function buildPageHref(nextPage: number): string {
    const params = new URLSearchParams();
    if (query.q) params.set("q", query.q);
    if (query.status !== "all") params.set("status", query.status);
    if (query.grantPlan !== "all") params.set("grantPlan", query.grantPlan);
    if (query.pageSize !== 20) params.set("pageSize", String(query.pageSize));
    if (nextPage > 1) params.set("page", String(nextPage));
    const qs = params.toString();
    return qs ? `/admin/promo-codes?${qs}` : "/admin/promo-codes";
  }

  const maxPage = Math.max(1, Math.ceil(result.total / result.pageSize));
  if (result.total > 0 && query.page > maxPage) {
    redirect(buildPageHref(maxPage));
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Pro 兑换码管理</h1>
        <p className="text-xs leading-5 text-muted-foreground">
          支持单次生成 1–100 个排除易混淆字符的随机码或自定义活动单码，实时追踪核销进度或随时一键作废。
        </p>
      </div>

      <AdminPromoCodesManager
        key={`${query.q}|${query.status}|${query.grantPlan}`}
        items={result.items}
        total={result.total}
        initialFilters={{
          q: query.q,
          status: query.status,
          grantPlan: query.grantPlan,
        }}
        timeZone={timeZone}
        pagination={
          <AdminPagination
            page={result.page}
            pageSize={result.pageSize}
            total={result.total}
            buildHref={buildPageHref}
          />
        }
      />
    </div>
  );
}
