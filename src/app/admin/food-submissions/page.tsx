import { redirect } from "next/navigation";
import { AdminFoodSubmissionsManager } from "@/components/admin/admin-food-submissions-manager";
import {
  AdminMigrationNotice,
  AdminPagination,
} from "@/components/admin/admin-server-ui";
import { requireAdminPageSession } from "@/lib/admin-auth";
import { isMysqlSchemaNotMigratedError } from "@/services/admin";
import {
  adminListSubmissionsQuerySchema,
  listFoodSubmissionsPage,
} from "@/services/foods";

function firstParam(val: string | string[] | undefined): string | undefined {
  return Array.isArray(val) ? val[0] : val;
}

export default async function AdminFoodSubmissionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPageSession();
  const raw = await searchParams;
  const parsed = adminListSubmissionsQuerySchema.safeParse({
    status: firstParam(raw.status),
    sort: firstParam(raw.sort),
    q: firstParam(raw.q),
    page: firstParam(raw.page),
    pageSize: firstParam(raw.pageSize) ?? "20",
  });

  const query = parsed.success
    ? { ...parsed.data, pageSize: parsed.data.pageSize ?? 20 }
    : {
        status: "pending" as const,
        sort: "popular" as const,
        q: "",
        page: 1,
        pageSize: 20,
      };

  const timeZone = process.env.APP_TIMEZONE ?? "Asia/Shanghai";

  let result: Awaited<ReturnType<typeof listFoodSubmissionsPage>> | null = null;
  let notMigrated = false;

  try {
    result = await listFoodSubmissionsPage(query);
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
        pageTitle="众包食物审核池"
        subtitle="审核历史候选并发布到公共食物参考库"
      />
    );
  }

  function buildPageHref(nextPage: number): string {
    const params = new URLSearchParams();
    if (query.status !== "pending") params.set("status", query.status);
    if (query.sort !== "popular") params.set("sort", query.sort);
    if (query.q) params.set("q", query.q);
    if (query.pageSize !== 20) params.set("pageSize", String(query.pageSize));
    if (nextPage > 1) params.set("page", String(nextPage));
    const qs = params.toString();
    return qs
      ? `/admin/food-submissions?${qs}`
      : "/admin/food-submissions";
  }

  const maxPage = Math.max(1, Math.ceil(result.total / result.pageSize));
  if (result.total > 0 && query.page > maxPage) {
    redirect(buildPageHref(maxPage));
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">众包食物审核池</h1>
        <p className="text-xs leading-5 text-muted-foreground">
          个人食物自动投递已关闭。这里只展示历史候选，发布前请核对名称、品牌和配料中是否含有个人信息。
        </p>
      </div>

      <AdminFoodSubmissionsManager
        key={`${query.status}|${query.sort}|${query.q}`}
        submissions={result.submissions}
        total={result.total}
        counts={result.counts}
        initialFilters={{
          status: query.status,
          sort: query.sort,
          q: query.q,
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
