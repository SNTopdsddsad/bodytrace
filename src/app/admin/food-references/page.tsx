import { redirect } from "next/navigation";
import { AdminFoodReferencesManager } from "@/components/admin/admin-food-references-manager";
import {
  AdminMigrationNotice,
  AdminPagination,
} from "@/components/admin/admin-server-ui";
import { requireAdminPageSession } from "@/lib/admin-auth";
import { isMysqlSchemaNotMigratedError } from "@/services/admin";
import {
  adminListFoodReferencesQuerySchema,
  listAdminFoodReferences,
} from "@/services/admin-food-references";

function firstParam(val: string | string[] | undefined): string | undefined {
  return Array.isArray(val) ? val[0] : val;
}

export default async function AdminFoodReferencesPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPageSession();
  const raw = await searchParams;
  const parsed = adminListFoodReferencesQuerySchema.safeParse({
    q: firstParam(raw.q),
    source: firstParam(raw.source),
    category: firstParam(raw.category),
    sort: firstParam(raw.sort),
    page: firstParam(raw.page),
    pageSize: firstParam(raw.pageSize),
  });

  const query = parsed.success
    ? parsed.data
    : {
        q: "",
        source: "all" as const,
        category: "",
        sort: "recent" as const,
        page: 1,
        pageSize: 20,
      };

  let result: Awaited<ReturnType<typeof listAdminFoodReferences>> | null = null;
  let notMigrated = false;

  try {
    result = await listAdminFoodReferences(query);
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
        pageTitle="公共食物参考库维护"
        subtitle="维护官方食物成分表、精选热门食品与搜索排序加权"
      />
    );
  }

  function buildPageHref(nextPage: number): string {
    const params = new URLSearchParams();
    if (query.q) params.set("q", query.q);
    if (query.source !== "all") params.set("source", query.source);
    if (query.category) params.set("category", query.category);
    if (query.sort !== "recent") params.set("sort", query.sort);
    if (query.pageSize !== 20) params.set("pageSize", String(query.pageSize));
    if (nextPage > 1) params.set("page", String(nextPage));
    const qs = params.toString();
    return qs ? `/admin/food-references?${qs}` : "/admin/food-references";
  }

  const maxPage = Math.max(1, Math.ceil(result.total / result.pageSize));
  if (result.total > 0 && query.page > maxPage) {
    redirect(buildPageHref(maxPage));
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          公共食物参考库维护
        </h1>
        <p className="text-xs leading-5 text-muted-foreground">
          统一管理官方《中国食物成分表》（cfcd）、运营精选条目（curated）与经审核发布的众包食品（community），支持多词检索与搜索加权调优。
        </p>
      </div>

      <AdminFoodReferencesManager
        key={`${query.q}|${query.source}|${query.category}|${query.sort}`}
        items={result.items}
        total={result.total}
        counts={result.counts}
        initialFilters={{
          q: query.q,
          source: query.source,
          category: query.category,
          sort: query.sort,
        }}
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
