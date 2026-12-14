import { redirect } from "next/navigation";
import {
  AdminMigrationNotice,
  AdminPagination,
} from "@/components/admin/admin-server-ui";
import { AdminUsersManager } from "@/components/admin/admin-users-manager";
import { requireAdminPageSession } from "@/lib/admin-auth";
import {
  adminListUsersQuerySchema,
  isMysqlSchemaNotMigratedError,
  listAdminUsers,
} from "@/services/admin";

function firstParam(val: string | string[] | undefined): string | undefined {
  return Array.isArray(val) ? val[0] : val;
}

export default async function AdminUsersPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireAdminPageSession();
  const raw = await searchParams;
  const parsed = adminListUsersQuerySchema.safeParse({
    q: firstParam(raw.q),
    accountStatus: firstParam(raw.accountStatus),
    tier: firstParam(raw.tier),
    page: firstParam(raw.page),
    pageSize: firstParam(raw.pageSize),
  });

  const query = parsed.success
    ? parsed.data
    : {
        q: "",
        accountStatus: "all" as const,
        tier: "all" as const,
        page: 1,
        pageSize: 20,
      };

  const timeZone = process.env.APP_TIMEZONE ?? "Asia/Shanghai";

  let result: Awaited<ReturnType<typeof listAdminUsers>> | null = null;
  let notMigrated = false;

  try {
    result = await listAdminUsers(query);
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
        pageTitle="用户与 Pro 会员管理"
        subtitle="检索用户运营档案、当日云端 AI 额度与人工授权管理"
      />
    );
  }

  function buildPageHref(nextPage: number): string {
    const params = new URLSearchParams();
    if (query.q) params.set("q", query.q);
    if (query.accountStatus !== "all") {
      params.set("accountStatus", query.accountStatus);
    }
    if (query.tier !== "all") params.set("tier", query.tier);
    if (query.pageSize !== 20) params.set("pageSize", String(query.pageSize));
    if (nextPage > 1) params.set("page", String(nextPage));
    const qs = params.toString();
    return qs ? `/admin/users?${qs}` : "/admin/users";
  }

  const maxPage = Math.max(1, Math.ceil(result.total / result.pageSize));
  if (result.total > 0 && query.page > maxPage) {
    redirect(buildPageHref(maxPage));
  }

  return (
    <div className="space-y-6">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">
          用户与 Pro 会员管理
        </h1>
        <p className="text-xs leading-5 text-muted-foreground">
          支持通过用户 ID、昵称、完整手机号或邮箱定位用户，核查实时 Pro 权益与当日 AI 额度，或执行可审计的人工开通、顺延与撤销。
        </p>
      </div>

      <AdminUsersManager
        key={`${query.q}|${query.accountStatus}|${query.tier}`}
        items={result.items}
        total={result.total}
        initialFilters={{
          q: query.q,
          accountStatus: query.accountStatus,
          tier: query.tier,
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
